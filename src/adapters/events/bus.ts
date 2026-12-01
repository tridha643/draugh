import { createHmac, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Layer, Option, PubSub, Schema, Stream } from "effect";
import { DeskEvent, type WebhookRecord } from "../../domain/api.ts";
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

const writeAtomic = (path: string, text: string): void => {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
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

/** Seq-ordered ring buffer + `PubSub` fan-out, per-instance feedback cursors, and signed tailnet webhooks. */
export const makeEventBus = (options: EventBusOptions = {}): Effect.Effect<EventBusShape> =>
  Effect.gen(function* () {
    const bufferSize = options.bufferSize ?? DEFAULT_BUFFER_SIZE;
    const doFetch = options.fetchImpl ?? fetch;
    const boardDir = options.boardDir ?? null;
    if (boardDir !== null) mkdirSync(boardDir, { recursive: true });
    const logPath = boardDir === null ? null : join(boardDir, "events.ndjson");
    const cursorsPath = boardDir === null ? null : join(boardDir, "cursors.json");

    const buffer = loadBacklog(logPath, bufferSize);
    const cursors = loadCursors(cursorsPath);
    const webhooks = new Map<string, WebhookRecord>();
    const pubsub = yield* PubSub.unbounded<DeskEvent>();
    const cursorOf = (instance: string): number => cursors.get(instance) ?? 0;

    const deliver = (hook: WebhookRecord, event: DeskEvent): Effect.Effect<void> => {
      const body = JSON.stringify(event);
      return Effect.tryPromise(() =>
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
    };

    const dispatch = (event: DeskEvent): Effect.Effect<void> =>
      Effect.forEach(
        [...webhooks.values()].filter((hook) => event.type === "mark.created" && hook.events.includes(event.type)),
        (hook) => Effect.forkDetach(deliver(hook, event)),
        { discard: true },
      );

    const record = (event: DeskEvent): void => {
      buffer.push(event);
      if (buffer.length > bufferSize) buffer.splice(0, buffer.length - bufferSize);
      if (logPath !== null) appendFileSync(logPath, `${JSON.stringify(event)}\n`);
    };

    const subscribe = (since: number): Stream.Stream<DeskEvent> =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading the backlog so nothing published in between is lost.
          const live = yield* PubSub.subscribe(pubsub);
          const backlog = buffer.filter((event) => event.seq > since);
          const lastSeq = backlog.at(-1)?.seq ?? since;
          return Stream.concat(
            Stream.fromIterable(backlog),
            Stream.fromSubscription(live).pipe(Stream.filter((event) => event.seq > lastSeq)),
          );
        }),
      );

    return {
      publish: (event) =>
        Effect.sync(() => record(event)).pipe(
          Effect.andThen(PubSub.publish(pubsub, event)),
          Effect.andThen(dispatch(event)),
        ),
      subscribe: (since, exclude) =>
        exclude === null ? subscribe(since) : subscribe(since).pipe(Stream.filter((e) => e.instance !== exclude)),
      feedbackCursor: (instance) => Effect.sync(() => cursorOf(instance)),
      advanceFeedbackCursor: (instance, seq) =>
        Effect.sync(() => {
          if (seq <= cursorOf(instance)) return;
          cursors.set(instance, seq);
          if (cursorsPath !== null) writeAtomic(cursorsPath, `${JSON.stringify(Object.fromEntries(cursors))}\n`);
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
