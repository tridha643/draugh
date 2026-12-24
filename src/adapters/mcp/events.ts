import { createHash } from "node:crypto";
import { Result, Schema } from "effect";
import type { ApiErrorCode, Caller, DeskApiHandlers, DeskEvent, WebhookEvent } from "../../domain/api.ts";
import { EVENT_CATALOG } from "../../domain/event-catalog.ts";
import { eventData, matchesEventCard, occurrenceOf, webhookEventNamed, publicEventOf } from "../../domain/events.ts";
import { DEFAULT_BOARD_ID, type WorkspaceHandlers } from "../../domain/workspace.ts";
import { isDeskError, toApiErrorEnvelope } from "../../ports/errors.ts";
import { type EventArgs, PollParams, SubscribeParams, UnsubscribeParams } from "./event-params.ts";
import { eventLookups, optionalDetail, plainDigest, reviewMarksOf } from "./event-lookups.ts";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

const MAX_POLL_EVENTS = 50;
const NEXT_POLL_MS = 5_000;
const DEFAULT_TTL_MS = 3_600_000;
const MIN_TTL_MS = 60_000;
const MAX_TTL_MS = 86_400_000;

type EventsResult = Readonly<Record<string, unknown>>;

interface EventsRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: Readonly<Record<string, string>>;
}

export type EventsOutcome = { readonly result: EventsResult } | { readonly error: EventsRpcError };

export const EVENTS_LIST_RESULT = { resultType: "complete", events: EVENT_CATALOG };

const failure = (code: number, message: string, data?: Readonly<Record<string, string>>): EventsOutcome => ({
  error: data === undefined ? { code, message } : { code, message, data },
});

class EventsFailure extends Error {
  readonly outcome: EventsOutcome;
  constructor(outcome: EventsOutcome) {
    super();
    this.outcome = outcome;
  }
}

const RPC_CODES: ReadonlyMap<ApiErrorCode, number> = new Map([
  ["bad_request", -32602],
  ["not_found", -32023],
  ["unauthorized", -32024],
  ["forbidden", -32024],
]);

export const outcomeOf = (err: unknown): EventsOutcome => {
  if (err instanceof EventsFailure) return err.outcome;
  if (!isDeskError(err)) return failure(-32603, err instanceof Error ? err.message : String(err));
  const { code, message } = toApiErrorEnvelope(err).error;
  return failure(RPC_CODES.get(code) ?? -32603, message);
};

const decodeParams = <S extends Schema.Decoder<unknown>>(schema: S, method: string, params: unknown): S["Type"] => {
  const decoded = Schema.decodeUnknownResult(schema)(params ?? {}, { errors: "all" });
  if (Result.isSuccess(decoded)) return decoded.success;
  throw new EventsFailure(failure(-32602, `Invalid ${method} params: ${decoded.failure.message}`));
};

const requireEvent = (name: string): WebhookEvent => {
  const event = webhookEventNamed(name);
  if (event !== null) return event;
  throw new EventsFailure(failure(-32023, `Unknown event "${name}"; call events/list.`, { kind: "event" }));
};

const parseCursor = (cursor: string | null | undefined): number | null => {
  if (cursor === null || cursor === undefined) return null;
  if (/^\d+$/.test(cursor)) return Number(cursor);
  throw new EventsFailure(failure(-32602, `Unknown cursor "${cursor}"; poll with cursor null to start from now.`));
};

const matches = (event: DeskEvent, name: WebhookEvent, args: EventArgs): boolean =>
  publicEventOf(event) === name && matchesEventCard(event, args.cardId);

interface PollWindow {
  readonly since: number;
  readonly head: number;
  readonly more: boolean;
  readonly truncated: boolean;
  readonly matched: ReadonlyArray<DeskEvent>;
}

const pollWindow = async (
  handlers: DeskApiHandlers,
  req: typeof PollParams.Type,
  name: WebhookEvent,
  caller: Caller,
): Promise<PollWindow> => {
  const cursor = parseCursor(req.cursor);
  const replay = await handlers.replayEvents(
    cursor ?? Number.MAX_SAFE_INTEGER,
    caller,
    name === "review.submitted" ? "reviews" : undefined,
  );
  const since = cursor ?? replay.head;
  const all = replay.events.filter((event) => matches(event, name, req.arguments ?? {}));
  const oldest = req.maxAgeMs === undefined ? Number.NEGATIVE_INFINITY : Date.now() - req.maxAgeMs;
  const matched = all.filter((event) => Date.parse(event.at) >= oldest);
  return {
    since,
    head: replay.head,
    more: replay.more ?? false,
    truncated: since < replay.floor || matched.length !== all.length,
    matched,
  };
};

export const pollBoardEvents = async (
  params: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
): Promise<EventsResult> => {
  const req = decodeParams(PollParams, "events/poll", params);
  const name = requireEvent(req.name);
  const boardId = req.arguments?.boardId ?? DEFAULT_BOARD_ID;
  const handlers = await workspace.board(boardId);
  const window = await pollWindow(handlers, req, name, caller);
  const limit = Math.min(req.maxEvents ?? MAX_POLL_EVENTS, MAX_POLL_EVENTS);
  const batch = window.matched.slice(0, limit);
  const hasMore = window.matched.length > limit;
  const found = await eventLookups(handlers, batch, caller);
  const events = found.visible.map((event) => {
    const single = event.marks === undefined ? found.marks.get(event.markId) : event.marks[0];
    return occurrenceOf(event, name, {
      ...eventData(event, boardId),
      ...optionalDetail("mark", single === undefined ? undefined : plainDigest(single)),
      ...optionalDetail("marks", event.marks ?? reviewMarksOf(event, found.marks)),
      ...(event.type === "review.submitted" && event.marks === undefined ? { markSource: "current" } : {}),
      ...optionalDetail("card", found.cards.get(event.cardId)),
    });
  });
  const cursor = hasMore ? (batch.at(-1)?.seq ?? window.since) : Math.max(window.since, window.head);
  return {
    resultType: "complete",
    events,
    ...(handlers.boardGeneration === undefined ? {} : { boardGeneration: handlers.boardGeneration }),
    cursor: String(cursor),
    truncated: window.truncated,
    hasMore: hasMore || window.more,
    nextPollMs: NEXT_POLL_MS,
  };
};

const subscriptionIdOf = (caller: Caller, url: string, name: string, args: EventArgs): string => {
  const key = JSON.stringify([caller.instance, url, name, args.boardId ?? DEFAULT_BOARD_ID, args.cardId ?? null]);
  return `sub_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
};

const grantTtlMs = (suggested: number | null | undefined): number => {
  if (suggested === undefined) return DEFAULT_TTL_MS;
  return Math.min(Math.max(suggested ?? MAX_TTL_MS, MIN_TTL_MS), MAX_TTL_MS);
};

const requireHttps = (url: string): void => {
  if (URL.parse(url)?.protocol === "https:") return;
  throw new EventsFailure(failure(-32602, "delivery.url must be an https URL."));
};

const subscribe = async (params: unknown, workspace: WorkspaceHandlers, caller: Caller): Promise<EventsResult> => {
  const req = decodeParams(SubscribeParams, "events/subscribe", params);
  const event = requireEvent(req.name);
  requireHttps(req.delivery.url);
  const args = req.arguments ?? {};
  const handlers = await workspace.board(args.boardId ?? DEFAULT_BOARD_ID);
  const refreshBefore = new Date(Date.now() + grantTtlMs(req.ttlMs)).toISOString();
  const hook = await handlers.subscribeWebhook(
    {
      id: subscriptionIdOf(caller, req.delivery.url, req.name, args),
      url: req.delivery.url,
      events: [event],
      format: "mcp-events",
      secret: req.delivery.secret,
      bearerToken: null,
      cardId: args.cardId ?? null,
      expiresAt: refreshBefore,
    },
    caller,
  );
  return { resultType: "complete", id: hook.id, refreshBefore, cursor: null, truncated: false };
};

const unsubscribe = async (params: unknown, workspace: WorkspaceHandlers, caller: Caller): Promise<EventsResult> => {
  const req = decodeParams(UnsubscribeParams, "events/unsubscribe", params);
  requireEvent(req.name);
  const args = req.arguments ?? {};
  const handlers = await workspace.board(args.boardId ?? DEFAULT_BOARD_ID);
  const { deleted } = await handlers.deleteWebhook(subscriptionIdOf(caller, req.delivery.url, req.name, args), caller);
  if (deleted) return {};
  throw new EventsFailure(failure(-32023, "No subscription matches that key.", { kind: "subscription" }));
};

type EventsMethod = (params: unknown, workspace: WorkspaceHandlers, caller: Caller) => Promise<EventsResult>;

const settle =
  (method: EventsMethod) =>
  async (params: unknown, workspace: WorkspaceHandlers, caller: Caller): Promise<EventsOutcome> => {
    try {
      return { result: await method(params, workspace, caller) };
    } catch (err) {
      return outcomeOf(err);
    }
  };

export const EVENTS_METHODS: ReadonlyMap<
  string,
  (params: unknown, workspace: WorkspaceHandlers, caller: Caller) => Promise<EventsOutcome>
> = new Map([
  ["events/poll", settle(pollBoardEvents)],
  ["events/subscribe", settle(subscribe)],
  ["events/unsubscribe", settle(unsubscribe)],
]);
