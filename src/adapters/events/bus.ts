import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { open, rename, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Option, PubSub, Schema, type Scope, Stream } from "effect";
import { DeskEvent, isEphemeralEvent, type WebhookRecord } from "../../domain/api.ts";
import { isTailnetOrLoopbackIp } from "../../domain/env.ts";
import { BadRequestError } from "../../ports/errors.ts";
import { EventBus, type EventBusShape } from "../../ports/events.ts";

/** Default in-memory backlog served to `subscribe(since)`. */
const DEFAULT_BUFFER_SIZE = 1_000;
const WEBHOOK_TIMEOUT_MS = 5_000;

const Cursors = Schema.Record(Schema.String, Schema.Int);
const decodeEventLine = Schema.decodeUnknownOption(Schema.fromJsonString(DeskEvent));

export interface EventBusOptions {
  /** Persists `events.ndjson` and `cursors.json` here; omit for a purely in-memory bus. */
  readonly boardDir?: string;
  readonly bufferSize?: number;
  /** Injected in tests so webhook delivery never touches the network. */
  readonly fetchImpl?: typeof fetch;
}

/** Webhook destinations must stay on loopback or the tailnet. */
export const isAllowedWebhookUrl = (raw: string): boolean => {
  const url = URL.parse(raw);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".ts.net") || isTailnetOrLoopbackIp(host);
};

/** `sha256=<hex>` HMAC of the exact request body, sent as `X-Desk-Signature-256`. */
export const signWebhookBody = (secret: string, body: string): string =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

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

/** Coalesces concurrent atomic file replacements so only the latest snapshot writes to disk. */
const createAtomicWriter = (path: string) => {
  const tmp = `${path}.tmp`;
  let latest: string | null = null;
  let activeWrite: Promise<void> = Promise.resolve();
  let queuedFlush: Promise<void> | null = null;

  const flushLatest = async (): Promise<void> => {
    queuedFlush = null;
    if (latest === null) return;
    const text = latest;
    latest = null;
    await writeFile(tmp, text, "utf8");
    await rename(tmp, path);
  };

  return (text: string): Promise<void> => {
    latest = text;
    if (queuedFlush === null) {
      const next = activeWrite.then(flushLatest);
      activeWrite = next.catch(() => undefined);
      queuedFlush = next;
    }
    return queuedFlush;
  };
};

const loadBacklog = (path: string | null, size: number): DeskEvent[] =>
  path !== null && existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line) => Option.toArray(decodeEventLine(line)))
        .slice(-size)
    : [];

const loadCursors = (path: string | null): Map<string, number> =>
  path !== null && existsSync(path)
    ? new Map(Object.entries(Schema.decodeUnknownSync(Schema.fromJsonString(Cursors))(readFileSync(path, "utf8"))))
    : new Map();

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

  return { push, after };
};

/** Seq-ordered ring buffer + `PubSub` fan-out, per-instance feedback cursors, and signed tailnet webhooks. */
/** The NDJSON log appender, released when the surrounding scope (the layer's runtime) closes; `null` in memory. */
const openLog = (logPath: string | null) =>
  logPath === null
    ? Effect.succeed(null)
    : Effect.acquireRelease(
        Effect.sync(() => createLineAppender(logPath)),
        (appender) => Effect.promise(appender.close),
      );

export const makeEventBus = (options: EventBusOptions = {}): Effect.Effect<EventBusShape, never, Scope.Scope> =>
  Effect.gen(function* () {
    const bufferSize = options.bufferSize ?? DEFAULT_BUFFER_SIZE;
    const doFetch = options.fetchImpl ?? fetch;
    const boardDir = options.boardDir ?? null;
    if (boardDir !== null) mkdirSync(boardDir, { recursive: true });
    const logPath = boardDir === null ? null : join(boardDir, "events.ndjson");
    const cursorsPath = boardDir === null ? null : join(boardDir, "cursors.json");

    const ring = createRingBuffer(loadBacklog(logPath, bufferSize), bufferSize);
    const appender = yield* openLog(logPath);
    const writeCursors = cursorsPath === null ? null : createAtomicWriter(cursorsPath);
    const cursors = loadCursors(cursorsPath);
    const webhooks = new Map<string, WebhookRecord>();
    const pubsub = yield* PubSub.unbounded<DeskEvent>();
    const cursorOf = (instance: string): number => cursors.get(instance) ?? 0;

    const deliver = (hook: WebhookRecord, event: DeskEvent, body: string): Effect.Effect<void> =>
      Effect.tryPromise(() =>
        doFetch(hook.url, {
          method: "POST",
          body,
          headers: {
            "Content-Type": "application/json",
            "X-Desk-Event": event.type,
            "X-Desk-Delivery": String(event.seq),
            "X-Desk-Signature-256": signWebhookBody(hook.secret, body),
          },
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        }),
      ).pipe(Effect.ignore);

    /** Only human marks wake webhooks; an agent sticky note must never start another agent's loop. */
    const dispatch = (event: DeskEvent): Effect.Effect<void> => {
      if (webhooks.size === 0 || event.type !== "mark.created" || event.authorKind === "agent") return Effect.void;
      const targets = [...webhooks.values()].filter((hook) => hook.events.includes("mark.created"));
      if (targets.length === 0) return Effect.void;
      const body = JSON.stringify(event);
      return Effect.forEach(targets, (hook) => Effect.forkDetach(deliver(hook, event, body)), { discard: true });
    };

    const persistEvent = (event: DeskEvent): Effect.Effect<void> =>
      appender === null ? Effect.void : Effect.promise(() => appender.append(`${JSON.stringify(event)}\n`));

    const subscribe = (since: number): Stream.Stream<DeskEvent> =>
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

    return {
      publish: (event) =>
        isEphemeralEvent(event)
          ? PubSub.publish(pubsub, event).pipe(Effect.asVoid)
          : Effect.sync(() => ring.push(event)).pipe(
              Effect.andThen(PubSub.publish(pubsub, event)),
              Effect.andThen(dispatch(event)),
              Effect.andThen(persistEvent(event)),
            ),
      subscribe: (since, exclude) =>
        exclude === null ? subscribe(since) : subscribe(since).pipe(Stream.filter((e) => e.instance !== exclude)),
      feedbackCursor: (instance) => Effect.sync(() => cursorOf(instance)),
      advanceFeedbackCursor: (instance, seq) =>
        Effect.suspend(() => {
          if (seq <= cursorOf(instance)) return Effect.void;
          cursors.set(instance, seq);
          if (writeCursors === null) return Effect.void;
          return Effect.promise(() => writeCursors(`${JSON.stringify(Object.fromEntries(cursors))}\n`));
        }),
      registerWebhook: (req, instance) =>
        Effect.suspend(() => {
          if (!isAllowedWebhookUrl(req.url)) {
            return Effect.fail(
              new BadRequestError({
                message: "webhook destinations must be loopback or tailnet hosts",
                issues: [
                  { path: "url", message: "host is not loopback, 100.64.0.0/10, fd7a:115c:a1e0::/48, or *.ts.net" },
                ],
              }),
            );
          }
          const hook: WebhookRecord = {
            id: `wh_${randomBytes(8).toString("hex")}`,
            url: req.url,
            events: [...new Set(req.events)],
            instance,
            createdAt: new Date().toISOString(),
            secret: `whsec_${randomBytes(32).toString("hex")}`,
          };
          webhooks.set(hook.id, hook);
          return Effect.succeed(hook);
        }),
      deleteWebhook: (id, instance) =>
        Effect.sync(() => webhooks.get(id)?.instance === instance && webhooks.delete(id)),
    } satisfies EventBusShape;
  });

export const EventBusLayer = (options: EventBusOptions = {}): Layer.Layer<EventBus> =>
  Layer.effect(EventBus, makeEventBus(options));
