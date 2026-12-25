import { createHash } from "node:crypto";
import { Result, Schema } from "effect";
import type { ApiErrorCode, Caller, DeskApiHandlers, DeskEvent, WebhookEvent } from "../../domain/api.ts";
import { EVENT_CATALOG } from "../../domain/event-catalog.ts";
import { matchesEventCard, occurrenceOf, webhookEventNamed, publicEventOf } from "../../domain/events.ts";
import { DEFAULT_BOARD_ID, type WorkspaceHandlers } from "../../domain/workspace.ts";
import { isDeskError, toApiErrorEnvelope } from "../../ports/errors.ts";
import { type EventArgs, PollParams, SubscribeParams, UnsubscribeParams } from "./event-params.ts";
import { occurrencesOf } from "./event-lookups.ts";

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
  { cursor, head = Number.POSITIVE_INFINITY }: { readonly cursor: number | null; readonly head?: number | undefined },
): Promise<PollWindow> => {
  // why: reviews are saved with the Board's seq, so a cursor at or past `head` has none to read.
  if (cursor !== null && cursor >= head) return { since: cursor, head, more: false, truncated: false, matched: [] };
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

interface EventPage {
  readonly events: ReadonlyArray<ReturnType<typeof occurrenceOf>>;
  readonly cursor: number;
  readonly truncated: boolean;
  readonly hasMore: boolean;
}

const pageOf = (boardGeneration: string | undefined, { cursor, ...page }: EventPage) => ({
  resultType: "complete",
  ...(boardGeneration === undefined ? {} : { boardGeneration }),
  ...page,
  cursor: String(cursor),
  nextPollMs: NEXT_POLL_MS,
});

const receiverOf = (caller: Caller, session: string | undefined): string =>
  session === undefined ? caller.instance : `${caller.instance}/${session}`;

// why: a client that names no session takes the board over when it subscribes, which is its first poll.
const claimsBoard = ({ session, cursor = null }: typeof PollParams.Type): boolean => session?.claims ?? cursor === null;

const heldCursor = (window: PollWindow, handedSeq: number | null) => {
  // why: the cursor waits before a review its receiver has not been handed, so it is heard here if that session ends.
  const waiting = window.matched.find(({ seq }) => seq > (handedSeq ?? 0));
  return waiting === undefined ? Math.max(window.since, window.head) : waiting.seq - 1;
};

const batchOf = (window: PollWindow, maxEvents: number | undefined) => {
  const limit = Math.min(maxEvents ?? MAX_POLL_EVENTS, MAX_POLL_EVENTS);
  const batch = window.matched.slice(0, limit);
  const lastBeforeCut = window.matched[limit] === undefined ? undefined : batch.at(-1);
  return {
    batch,
    cursor: lastBeforeCut?.seq ?? Math.max(window.since, window.head),
    hasMore: lastBeforeCut !== undefined || window.more,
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
  const asked = parseCursor(req.cursor);
  const receiver = receiverOf(caller, req.session?.id);
  const isReview = name === "review.submitted";
  const turn = isReview
    ? await workspace.listenForReviews(boardId, { receiver, seq: asked, claims: claimsBoard(req) })
    : { isReceiver: true, seq: asked };
  const from = { cursor: turn.isReceiver ? turn.seq : asked, head: turn.head };
  const window = await pollWindow(handlers, req, name, caller, from);
  const { truncated } = window;
  const hold = (cursor: number) => pageOf(handlers.boardGeneration, { events: [], cursor, truncated, hasMore: false });
  if (!turn.isReceiver) return hold(heldCursor(window, turn.seq));

  const { batch, cursor, hasMore } = batchOf(window, req.maxEvents);
  // why: another session can connect after `listen`, so handing over checks again and only one of them gets the batch.
  if (isReview && batch[0] !== undefined && !(await workspace.handOverReviews(boardId, receiver, cursor)))
    return hold(window.since);
  const events = await occurrencesOf(batch, name, boardId, handlers, caller);
  return pageOf(handlers.boardGeneration, { events, cursor, truncated, hasMore });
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
