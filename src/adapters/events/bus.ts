import { createHmac, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Option, PubSub, Schema, type Scope, Stream } from "effect";
import { DeskEvent, isEphemeralEvent, type WebhookEvent, type WebhookRecord } from "../../domain/api.ts";
import type { InstanceId } from "../../domain/board.ts";
import { eventData, matchesEventCard, occurrenceOf, publicEventOf, routinePayloadOf } from "../../domain/events.ts";
import { MAX_FEEDBACK_CURSORS, MAX_WEBHOOKS_PER_BOARD, MAX_WEBHOOK_RESPONSE_BYTES } from "../../domain/limits.ts";
import {
  DEFAULT_SELF_PORTS,
  classifyIp,
  isAllowedResolvedWebhookIp,
  isAllowedWebhookUrl,
  webhookHostOf,
} from "../../domain/webhooks.ts";
import { DEFAULT_BOARD_ID } from "../../domain/workspace.ts";
import { BadRequestError } from "../../ports/errors.ts";
import { EventBus, type EventBusShape } from "../../ports/events.ts";

export { isAllowedWebhookUrl };

/** Default in-memory backlog served to `subscribe(since)`. */
const DEFAULT_BUFFER_SIZE = 1_000;
const MIN_PUBSUB_CAPACITY = 64;
const WEBHOOK_TIMEOUT_MS = 5_000;

export type HostLookup = (hostname: string) => Promise<ReadonlyArray<string>>;

const defaultLookup: HostLookup = async (hostname) => {
  const entries = await dnsLookup(hostname, { all: true });
  return entries.map((entry) => entry.address);
};

const Cursors = Schema.Record(Schema.String, Schema.Int);
const decodeEventLine = Schema.decodeUnknownOption(Schema.fromJsonString(DeskEvent));

export interface EventBusOptions {
  readonly eventLog?: {
    readonly append: EventBusShape["publish"];
    readonly replay: EventBusShape["replay"];
    readonly subscribe: (since: number) => Stream.Stream<DeskEvent>;
    readonly cursors: Effect.Effect<ReadonlyArray<readonly [instance: string, seq: number]>>;
    readonly saveCursor: (instance: InstanceId, seq: number) => Promise<void>;
  };
  /** Persists `events.ndjson` here without an `eventLog`, and holds an older version's `cursors.json`. */
  readonly boardDir?: string;
  readonly bufferSize?: number;
  /** Injected in tests so webhook delivery never touches the network. */
  readonly fetchImpl?: typeof fetch;
  /** Names this board in `grok-routine` and `mcp-events` payloads. */
  readonly boardId?: string;
  /** `DESK_WEBHOOK_ALLOWED_HOSTS`: external HTTPS hosts (or explicitly allowed loopback hosts) trusted for webhooks. */
  readonly allowedWebhookHosts?: ReadonlySet<string>;
  /** Ports owned by Draugh itself; loopback webhooks targeting these ports are always refused. */
  readonly blockedWebhookPorts?: ReadonlySet<number> | undefined;
  /** Injected in tests so DNS resolution checks never depend on external resolvers. */
  readonly lookupIp?: HostLookup | undefined;
  /** Injected in tests to pin webhook timestamps and expiry. */
  readonly now?: () => number;
}

/** Drains at most `maxBytes` of a response body and cancels the stream past the cap so connections close cleanly. */
const drainBoundedBody = async (res: Response, maxBytes: number): Promise<void> => {
  const reader = res.body?.getReader();
  if (reader === undefined) return;
  let seen = 0;
  try {
    while (seen < maxBytes) {
      const { done, value } = await reader.read();
      if (done) return;
      seen += value.byteLength;
    }
    await reader.cancel();
  } finally {
    reader.releaseLock();
  }
};

/** Verifies all DNS-resolved IPs for a hostname destination before firing a webhook fetch. */
const verifyWebhookTarget = async (
  rawUrl: string,
  allowedHosts: ReadonlySet<string>,
  lookupIp: HostLookup,
): Promise<boolean> => {
  const host = webhookHostOf(rawUrl);
  if (classifyIp(host) !== "invalid") return true;
  const addresses = await lookupIp(host);
  return addresses.length !== 0 && addresses.every((ip) => isAllowedResolvedWebhookIp(host, ip, allowedHosts));
};

/** `sha256=<hex>` HMAC of the exact request body, sent as `X-Desk-Signature-256`. */
export const signWebhookBody = (secret: string, body: string): string =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** Standard Webhooks `v1,<base64>` HMAC over `id.timestamp.body`, keyed by the base64 bytes after `whsec_`. */
export const signStandardWebhook = (secret: string, id: string, timestamp: number, body: string): string => {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
};

interface Delivery {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

const deskDelivery = (hook: WebhookRecord, event: DeskEvent, body: string): Delivery => ({
  body,
  headers: {
    "X-Desk-Event": event.type,
    "X-Desk-Delivery": String(event.seq),
    "X-Desk-Signature-256": signWebhookBody(hook.secret, body),
  },
});

/** SEP-3415 webhook delivery: an `EventOccurrence` without replay (`cursor: null`), Standard Webhooks signed. */
const mcpDelivery = (hook: WebhookRecord, event: DeskEvent, name: WebhookEvent, boardId: string, nowMs: number) => {
  const body = JSON.stringify({ ...occurrenceOf(event, name, eventData(event, boardId)), cursor: null });
  const id = `msg_${randomBytes(12).toString("hex")}`;
  const timestamp = Math.floor(nowMs / 1_000);
  return {
    body,
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signStandardWebhook(hook.secret, id, timestamp, body),
      "X-MCP-Subscription-Id": hook.id,
    },
  } satisfies Delivery;
};

const deliveryFor = (
  hook: WebhookRecord,
  event: DeskEvent,
  name: WebhookEvent,
  boardId: string,
  nowMs: number,
): Delivery => {
  if (hook.format === "mcp-events") return mcpDelivery(hook, event, name, boardId, nowMs);
  const payload = hook.format === "grok-routine" ? routinePayloadOf(event, name, boardId) : event;
  return deskDelivery(hook, event, JSON.stringify(payload));
};

const authorizationOf = (hook: WebhookRecord): Record<string, string> =>
  hook.bearerToken === null ? {} : { Authorization: `Bearer ${hook.bearerToken}` };

const isExpired = (hook: WebhookRecord, nowMs: number): boolean =>
  hook.expiresAt !== null && Date.parse(hook.expiresAt) <= nowMs;

const wantsEvent = (hook: WebhookRecord, name: WebhookEvent, event: DeskEvent): boolean =>
  hook.events.includes(name) && matchesEventCard(event, hook.cardId);

/**
 * Coalesces concurrent NDJSON appends onto one persistent async `FileHandle` while preserving durability.
 * `close` waits for in-flight writes, then releases the handle.
 */
const createLineAppender = (path: string) => {
  let pending: string[] = [];
  let handle: FileHandle | null = null;
  let activeWrite: Promise<void> = Promise.resolve();
  let queuedFlush: Promise<void> | null = null;

  const flushBatch = async (): Promise<void> => {
    queuedFlush = null;
    if (pending.length === 0) return;
    const batch = pending.length === 1 ? (pending[0] ?? "") : pending.join("");
    pending = [];
    handle ??= await open(path, "a");
    await handle.write(batch, null, "utf8");
  };

  const append = (line: string): Promise<void> => {
    pending.push(line);
    if (queuedFlush === null) {
      const next = activeWrite.then(flushBatch);
      activeWrite = next.catch(() => undefined);
      queuedFlush = next;
    }
    return queuedFlush;
  };

  const close = async (): Promise<void> => {
    await activeWrite;
    await handle?.close();
  };

  return { append, close };
};

export const parseBacklog = (text: string, size: number): DeskEvent[] =>
  text
    .split("\n")
    .flatMap((line) => Option.toArray(decodeEventLine(line)))
    .slice(-size);

/** Cursors written by versions that kept them in a file. */
const legacyCursors = (boardDir: string | null): ReadonlyArray<readonly [string, number]> => {
  const path = boardDir === null ? null : join(boardDir, "cursors.json");
  if (path === null || !existsSync(path)) return [];
  return Object.entries(Schema.decodeUnknownSync(Schema.fromJsonString(Cursors))(readFileSync(path, "utf8")));
};

/** O(1)-amortized ring buffer storing the newest `capacity` events in seq order. */
const createRingBuffer = (initial: DeskEvent[], capacity: number) => {
  let items = initial;
  let head = 0;

  const push = (event: DeskEvent): void => {
    items.push(event);
    if (items.length - head > capacity) head += 1;
    if (head >= capacity && head * 2 >= items.length) {
      items = items.slice(head);
      head = 0;
    }
  };

  const after = (since: number): DeskEvent[] => {
    const last = items[items.length - 1];
    if (items.length <= head || last === undefined || last.seq <= since) return [];
    const out: DeskEvent[] = [];
    for (let i = head; i < items.length; i += 1) {
      const event = items[i];
      if (event !== undefined && event.seq > since) out.push(event);
    }
    return out;
  };

  /** Newest retained seq, or 0 when nothing is retained. */
  const last = (): number => items.at(-1)?.seq ?? 0;

  /** Just below the oldest retained event: anything at or before it may be gone. */
  const floor = (): number => (items[head]?.seq ?? 1) - 1;

  return { push, after, last, floor };
};

const webhookSettings = (options: EventBusOptions) => ({
  boardId: options.boardId ?? DEFAULT_BOARD_ID,
  allowedHosts: options.allowedWebhookHosts ?? new Set<string>(),
  blockedPorts: options.blockedWebhookPorts ?? DEFAULT_SELF_PORTS,
  lookupIp: options.lookupIp ?? defaultLookup,
  now: options.now ?? Date.now,
});

const loadBacklog = (logPath: string | null, bufferSize: number) =>
  logPath !== null && existsSync(logPath) ? parseBacklog(readFileSync(logPath, "utf8"), bufferSize) : [];

const openLog = (logPath: string | null) =>
  logPath === null
    ? Effect.succeed(null)
    : Effect.acquireRelease(
        Effect.sync(() => createLineAppender(logPath)),
        (appender) => Effect.promise(appender.close),
      );

/** The board's cursors and a background `save`. A failed save is dropped, and closing the bus waits for the rest. */
const openCursors = Effect.fn(function* ({ boardDir, eventLog }: EventBusOptions) {
  const cursors = new Map(legacyCursors(boardDir ?? null));
  if (eventLog === undefined) return { cursors, save: () => undefined };
  for (const [instance, seq] of yield* eventLog.cursors) {
    cursors.set(instance, Math.max(seq, cursors.get(instance) ?? 0));
  }
  let saves: Promise<unknown> = Promise.resolve();
  yield* Effect.addFinalizer(() => Effect.promise(() => saves));
  const save = (instance: InstanceId, seq: number): void => {
    saves = Promise.allSettled([saves, eventLog.saveCursor(instance, seq)]);
  };
  return { cursors, save };
});

const eventPath = (options: EventBusOptions) =>
  options.eventLog || !options.boardDir ? null : join(options.boardDir, "events.ndjson");

export const makeEventBus = (options: EventBusOptions = {}): Effect.Effect<EventBusShape, never, Scope.Scope> =>
  Effect.gen(function* () {
    const bufferSize = options.bufferSize ?? DEFAULT_BUFFER_SIZE;
    const doFetch = options.fetchImpl ?? fetch;
    const { boardId, allowedHosts, blockedPorts, lookupIp, now } = webhookSettings(options);
    const boardDir = options.boardDir ?? null;
    if (boardDir !== null) mkdirSync(boardDir, { recursive: true });
    const logPath = eventPath(options);

    const ring = createRingBuffer(loadBacklog(logPath, bufferSize), bufferSize);
    const appender = yield* openLog(logPath);
    const { cursors, save: saveCursor } = yield* openCursors(options);
    const webhooks = new Map<string, WebhookRecord>();
    const pubsub = yield* PubSub.sliding<DeskEvent>(Math.max(bufferSize, MIN_PUBSUB_CAPACITY));
    const cursorOf = (instance: string): number => cursors.get(instance) ?? 0;

    const deliver = (hook: WebhookRecord, event: DeskEvent, name: WebhookEvent): Effect.Effect<void> =>
      Effect.tryPromise(async () => {
        if (!(await verifyWebhookTarget(hook.url, allowedHosts, lookupIp))) return;
        const { body, headers } = deliveryFor(hook, event, name, boardId, now());
        const res = await doFetch(hook.url, {
          method: "POST",
          body,
          headers: { "Content-Type": "application/json", ...authorizationOf(hook), ...headers },
          redirect: "error",
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        await drainBoundedBody(res, MAX_WEBHOOK_RESPONSE_BYTES);
      }).pipe(Effect.ignore);

    /** Live hooks; expired ones are dropped on the way. */
    const liveHooks = (): ReadonlyArray<WebhookRecord> => {
      const nowMs = now();
      for (const hook of webhooks.values()) if (isExpired(hook, nowMs)) webhooks.delete(hook.id);
      return [...webhooks.values()];
    };

    /** Agent sticky notes must never wake webhooks or start another agent's loop. */
    const dispatch = (event: DeskEvent): Effect.Effect<void> => {
      const name = publicEventOf(event);
      if (name === null) return Effect.void;
      const targets = liveHooks().filter((hook) => wantsEvent(hook, name, event));
      return Effect.asVoid(Effect.forEach(targets, (hook) => Effect.forkDetach(deliver(hook, event, name))));
    };

    const persistEvent = (event: DeskEvent, status?: "committed"): Effect.Effect<void> => {
      if (options.eventLog) return status === "committed" ? Effect.void : options.eventLog.append(event);
      return appender === null ? Effect.void : Effect.promise(() => appender.append(`${JSON.stringify(event)}\n`));
    };

    const local = (since: number): Stream.Stream<DeskEvent> =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading the backlog so nothing published in between is lost.
          const live = yield* PubSub.subscribe(pubsub);
          const backlog = ring.after(since);
          const lastSeq = backlog.at(-1)?.seq ?? since;
          return Stream.concat(
            Stream.fromIterable(backlog),
            Stream.fromSubscription(live).pipe(
              Stream.filter((event) => event.seq > lastSeq || isEphemeralEvent(event)),
            ),
          );
        }),
      );

    const subscribe = (since: number) =>
      options.eventLog
        ? Stream.merge(options.eventLog.subscribe(since), local(since).pipe(Stream.filter(isEphemeralEvent)))
        : local(since);
    return {
      publish: (event, status) =>
        isEphemeralEvent(event)
          ? PubSub.publish(pubsub, event).pipe(Effect.asVoid)
          : Effect.sync(() => ring.push(event)).pipe(
              Effect.andThen(PubSub.publish(pubsub, event)),
              Effect.andThen(dispatch(event)),
              Effect.andThen(persistEvent(event, status)),
            ),
      subscribe: (since, exclude) =>
        exclude === null ? subscribe(since) : subscribe(since).pipe(Stream.filter((e) => e.instance !== exclude)),
      replay:
        options.eventLog?.replay ??
        ((since) => Effect.sync(() => ({ events: ring.after(since), head: ring.last(), floor: ring.floor() }))),
      feedbackCursor: (instance) => Effect.sync(() => cursorOf(instance)),
      advanceFeedbackCursor: (instance, seq) =>
        Effect.sync(() => {
          if (seq <= cursorOf(instance)) return;
          cursors.delete(instance);
          cursors.set(instance, seq);
          if (cursors.size > MAX_FEEDBACK_CURSORS) {
            const oldest = cursors.keys().next().value;
            if (oldest !== undefined) cursors.delete(oldest);
          }
          saveCursor(instance, seq);
        }),
      registerWebhook: (req, instance) =>
        Effect.suspend(() => {
          if (!isAllowedWebhookUrl(req.url, allowedHosts, blockedPorts)) {
            return Effect.fail(
              new BadRequestError({
                message: "webhook destinations must be tailnet or DESK_WEBHOOK_ALLOWED_HOSTS hosts",
                issues: [
                  {
                    path: "url",
                    message:
                      "host is not 100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net, or an allowlisted host (loopback requires explicit allowlist and non-self port)",
                  },
                ],
              }),
            );
          }
          liveHooks();
          const id = req.id ?? `wh_${randomBytes(8).toString("hex")}`;
          if (!webhooks.has(id) && webhooks.size === MAX_WEBHOOKS_PER_BOARD) {
            return Effect.fail(
              new BadRequestError({
                message: `maximum of ${MAX_WEBHOOKS_PER_BOARD} webhooks per board reached`,
                issues: [],
              }),
            );
          }
          const hook: WebhookRecord = {
            ...req,
            id,
            events: [...new Set(req.events)],
            instance,
            createdAt: new Date(now()).toISOString(),
            secret: req.secret ?? `whsec_${randomBytes(32).toString("hex")}`,
          };
          webhooks.set(hook.id, hook);
          return Effect.succeed(hook);
        }),
      deleteWebhook: (id, instance) =>
        Effect.sync(() => webhooks.get(id)?.instance === instance && webhooks.delete(id)),
      dropWebhooks: (instance) =>
        Effect.sync(() => {
          for (const hook of webhooks.values()) if (hook.instance === instance) webhooks.delete(hook.id);
        }),
    } satisfies EventBusShape;
  });

export const EventBusLayer = (options: EventBusOptions = {}): Layer.Layer<EventBus> =>
  Layer.effect(EventBus, makeEventBus(options));
