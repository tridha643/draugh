import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Effect, Layer, PubSub, type Scope, Stream } from "effect";
import { DeskEvent, isEphemeralEvent, type WebhookEvent, type WebhookRecord } from "../../domain/api.ts";
import { publicEventOf } from "../../domain/events.ts";
import { MAX_FEEDBACK_CURSORS, MAX_WEBHOOKS_PER_BOARD, MAX_WEBHOOK_RESPONSE_BYTES } from "../../domain/limits.ts";
import { DEFAULT_SELF_PORTS, isAllowedWebhookUrl } from "../../domain/webhooks.ts";
import { DEFAULT_BOARD_ID } from "../../domain/workspace.ts";
import { BadRequestError } from "../../ports/errors.ts";
import { EventBus, type EventBusShape } from "../../ports/events.ts";
import {
  type HostLookup,
  defaultLookup,
  verifyWebhookTarget,
  deliveryFor,
  authorizationOf,
  WEBHOOK_TIMEOUT_MS,
  drainBoundedBody,
  isExpired,
  wantsEvent,
} from "./webhook-delivery.ts";
import { eventPath, loadBacklog, openLog, legacyCursors } from "./event-log-file.ts";
import { createRingBuffer } from "./ring-buffer.ts";

const DEFAULT_BUFFER_SIZE = 1_000;
const MIN_PUBSUB_CAPACITY = 64;

export interface EventBusOptions {
  readonly eventLog?: {
    readonly append: EventBusShape["publish"];
    readonly replay: EventBusShape["replay"];
    readonly subscribe: (since: number) => Stream.Stream<DeskEvent>;
    readonly feedbackCursor: EventBusShape["feedbackCursor"];
    readonly advanceFeedbackCursor: EventBusShape["advanceFeedbackCursor"];
  };
  readonly boardDir?: string;
  readonly bufferSize?: number;
  readonly fetchImpl?: typeof fetch;
  readonly boardId?: string;
  readonly allowedWebhookHosts?: ReadonlySet<string>;
  readonly blockedWebhookPorts?: ReadonlySet<number> | undefined;
  readonly lookupIp?: HostLookup | undefined;
  readonly now?: () => number;
}

const webhookSettings = (options: EventBusOptions) => ({
  boardId: options.boardId ?? DEFAULT_BOARD_ID,
  allowedHosts: options.allowedWebhookHosts ?? new Set<string>(),
  blockedPorts: options.blockedWebhookPorts ?? DEFAULT_SELF_PORTS,
  lookupIp: options.lookupIp ?? defaultLookup,
  now: options.now ?? Date.now,
});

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
    const cursors = new Map(legacyCursors(boardDir));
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

    const liveHooks = (): ReadonlyArray<WebhookRecord> => {
      const nowMs = now();
      for (const hook of webhooks.values()) if (isExpired(hook, nowMs)) webhooks.delete(hook.id);
      return [...webhooks.values()];
    };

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
          // why: subscribe before reading the backlog, or an event published in between is lost.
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
      feedbackCursor: (instance) =>
        options.eventLog
          ? Effect.map(options.eventLog.feedbackCursor(instance), (seq) => Math.max(seq, cursorOf(instance)))
          : Effect.sync(() => cursorOf(instance)),
      advanceFeedbackCursor: (instance, seq) =>
        Effect.gen(function* () {
          const local = cursorOf(instance);
          if (seq <= local) return local;
          const previous = options.eventLog ? yield* options.eventLog.advanceFeedbackCursor(instance, seq) : local;
          const latest = Math.max(seq, cursorOf(instance));
          cursors.delete(instance);
          cursors.set(instance, latest);
          if (cursors.size > MAX_FEEDBACK_CURSORS) {
            const oldest = cursors.keys().next().value;
            if (oldest !== undefined) cursors.delete(oldest);
          }
          return Math.max(local, previous);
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
