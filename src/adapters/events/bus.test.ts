import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Fiber, Schema, Scope, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { DeskEvent } from "../../domain/api.ts";
import { CardId, InstanceId, MarkId } from "../../domain/board.ts";
import type { EventBusShape } from "../../ports/events.ts";
import { isAllowedWebhookUrl, makeEventBus, signWebhookBody, type EventBusOptions } from "./bus.ts";

const iid = Schema.decodeSync(InstanceId);
const agent = iid("codex@vps-1");
const human = iid("tri@mac");

const event = (seq: number, overrides: Partial<DeskEvent> = {}): DeskEvent => ({
  seq,
  type: "card.written",
  instance: agent,
  at: "2026-01-15T10:00:00.000Z",
  cardId: Schema.decodeSync(CardId)("welcome"),
  markId: null,
  ...overrides,
});

const markEvent = (seq: number): DeskEvent =>
  event(seq, { type: "mark.created", instance: human, cardId: null, markId: Schema.decodeSync(MarkId)(`m${seq}`) });

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
const scopes: Scope.Closeable[] = [];
const openIn = (scope: Scope.Closeable, options: EventBusOptions = {}): Promise<EventBusShape> =>
  run(makeEventBus(options).pipe(Scope.provide(scope)));
const open = (options: EventBusOptions = {}): Promise<EventBusShape> => {
  const scope = Effect.runSync(Scope.make());
  scopes.push(scope);
  return openIn(scope, options);
};
/** This process's open file descriptors (macOS `/dev/fd`, Linux `/proc/self/fd`). */
const openFds = (): number => readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
const publishAll = (bus: EventBusShape, events: ReadonlyArray<DeskEvent>) =>
  run(Effect.forEach(events, bus.publish, { discard: true }));
const take = (stream: Stream.Stream<DeskEvent>, n: number) => run(Stream.runCollect(Stream.take(stream, n)));
const seqs = (events: ReadonlyArray<DeskEvent>) => events.map((e) => e.seq);

const dirs: string[] = [];
afterEach(async () => {
  for (const scope of scopes.splice(0)) await run(Scope.close(scope, Exit.void));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-events-"));
  dirs.push(dir);
  return dir;
};

interface Delivery {
  readonly url: string;
  readonly body: string;
  readonly headers: Record<string, string>;
}

/** Records webhook POSTs and resolves `next()` as each arrives. */
const recordingFetch = (fail = false) => {
  const deliveries: Delivery[] = [];
  const waiters: Array<(d: Delivery) => void> = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const delivery = {
      url: String(input),
      body: String(init?.body),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    };
    deliveries.push(delivery);
    waiters.shift()?.(delivery);
    if (fail) throw new TypeError("connection refused");
    return new Response(null, { status: 204 });
  };
  const next = () => new Promise<Delivery>((resolve) => waiters.push(resolve));
  return { fetchImpl, deliveries, next };
};

describe("adapters/events/bus", () => {
  it("replays the backlog after `since`, then streams live events in seq order", async () => {
    const bus = await open();
    await publishAll(bus, [event(1), event(2)]);
    const fiber = Effect.runFork(Stream.runCollect(Stream.take(bus.subscribe(1, null), 3)));
    await publishAll(bus, [event(3), event(4)]);
    expect(seqs(await run(Fiber.join(fiber)))).toEqual([2, 3, 4]);
  });

  it("skips events authored by the excluded instance", async () => {
    const bus = await open();
    await publishAll(bus, [event(1), markEvent(2), event(3), markEvent(4)]);
    expect(seqs(await take(bus.subscribe(0, agent), 2))).toEqual([2, 4]);
    expect(seqs(await take(bus.subscribe(0, null), 4))).toEqual([1, 2, 3, 4]);
  });

  it("fans out ephemeral viewport.focus live without logging or replaying it", async () => {
    const boardDir = tempDir();
    const bus = await open({ boardDir });
    await publishAll(bus, [event(1)]);
    const fiber = Effect.runFork(Stream.runCollect(Stream.take(bus.subscribe(0, null), 3)));
    const focus = event(1, { type: "viewport.focus", focus: { cardId: null, bounds: { x: 0, y: 0, w: 1, h: 1 } } });
    await publishAll(bus, [focus, event(2)]);
    expect((await run(Fiber.join(fiber))).map((e) => e.type)).toEqual([
      "card.written",
      "viewport.focus",
      "card.written",
    ]);
    expect(seqs(await take(bus.subscribe(0, null), 2))).toEqual([1, 2]);
    expect(readFileSync(join(boardDir, "events.ndjson"), "utf8")).not.toContain("viewport.focus");
  });

  it("drops live repeats at or below the backlog's last seq", async () => {
    const bus = await open();
    await publishAll(bus, [event(1), event(2)]);
    const fiber = Effect.runFork(Stream.runCollect(Stream.take(bus.subscribe(0, null), 3)));
    await publishAll(bus, [event(2), event(1), event(3)]);
    expect(seqs(await run(Fiber.join(fiber)))).toEqual([1, 2, 3]);
  });

  it("keeps only the newest events in the ring buffer", async () => {
    const bus = await open({ bufferSize: 2 });
    await publishAll(bus, [event(1), event(2), event(3)]);
    expect(seqs(await take(bus.subscribe(0, null), 2))).toEqual([2, 3]);
  });

  it("releases the event log handle after in-flight writes when its scope closes", async () => {
    const boardDir = tempDir();
    const scope = Effect.runSync(Scope.make());
    const before = openFds();
    const bus = await openIn(scope, { boardDir });
    await publishAll(bus, [event(1)]);
    expect(openFds()).toBe(before + 1);
    const pending = run(bus.publish(event(2)));
    await run(Scope.close(scope, Exit.void));
    await pending;
    expect(openFds()).toBe(before);
    expect(readFileSync(join(boardDir, "events.ndjson"), "utf8").trim().split("\n")).toHaveLength(2);
    const idle = Effect.runSync(Scope.make());
    await openIn(idle, { boardDir: tempDir() });
    await run(Scope.close(idle, Exit.void));
    expect(openFds()).toBe(before);
  });

  it("persists the event log and feedback cursors under boardDir", async () => {
    const boardDir = tempDir();
    const bus = await open({ boardDir });
    await publishAll(bus, [event(1), markEvent(2)]);
    expect(readFileSync(join(boardDir, "events.ndjson"), "utf8").trim().split("\n")).toHaveLength(2);

    expect(await run(bus.feedbackCursor(agent))).toBe(0);
    await run(bus.advanceFeedbackCursor(agent, 5));
    await run(bus.advanceFeedbackCursor(agent, 3));
    expect(await run(bus.feedbackCursor(agent))).toBe(5);

    const reopened = await open({ boardDir });
    expect(await run(reopened.feedbackCursor(agent))).toBe(5);
    expect(await run(reopened.feedbackCursor(human))).toBe(0);
    expect(seqs(await take(reopened.subscribe(0, null), 2))).toEqual([1, 2]);
  });

  it("accepts only loopback and tailnet webhook destinations", async () => {
    const allowed = [
      "http://127.0.0.1:9000/hook",
      "http://localhost:9000/hook",
      "http://[::1]:9000/hook",
      "http://100.101.1.2/hook",
      "https://agent.tail1234.ts.net/hook",
      "http://[fd7a:115c:a1e0::1]/hook",
    ];
    const rejected = [
      "https://example.com/hook",
      "http://8.8.8.8/hook",
      "http://100.128.0.1/",
      "ftp://127.0.0.1/",
      "nope",
    ];
    expect(allowed.filter(isAllowedWebhookUrl)).toEqual(allowed);
    expect(rejected.filter(isAllowedWebhookUrl)).toEqual([]);

    const bus = await open();
    const error = await run(
      Effect.flip(bus.registerWebhook({ url: "https://example.com/x", events: ["mark.created"] }, agent)),
    );
    expect(error).toMatchObject({ _tag: "BadRequestError", issues: [{ path: "url" }] });
  });

  it("posts HMAC-signed mark.created payloads to registered webhooks only", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const hook = await run(bus.registerWebhook({ url: "http://100.101.1.2/hook", events: ["mark.created"] }, agent));
    expect(hook).toMatchObject({ url: "http://100.101.1.2/hook", events: ["mark.created"], instance: agent });
    expect(hook.id).toMatch(/^wh_[0-9a-f]{16}$/);
    expect(hook.secret).toMatch(/^whsec_[0-9a-f]{64}$/);

    const arrived = recorder.next();
    const agentNote = { ...markEvent(2), instance: agent, authorKind: "agent" as const };
    await publishAll(bus, [event(1), agentNote, markEvent(3)]);
    const delivery = await arrived;
    expect(JSON.parse(delivery.body)).toEqual(markEvent(3));
    expect(delivery.headers).toMatchObject({
      "content-type": "application/json",
      "x-desk-event": "mark.created",
      "x-desk-delivery": "3",
      "x-desk-signature-256": signWebhookBody(hook.secret, delivery.body),
    });
    expect(recorder.deliveries).toHaveLength(1);
  });

  it("only lets the owner delete a webhook, and stops delivering once deleted", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const first = await run(bus.registerWebhook({ url: "http://127.0.0.1:1/a", events: ["mark.created"] }, agent));
    expect(await run(bus.deleteWebhook(first.id, human))).toBe(false);
    expect(await run(bus.deleteWebhook(first.id, agent))).toBe(true);
    expect(await run(bus.deleteWebhook(first.id, agent))).toBe(false);

    await run(bus.registerWebhook({ url: "http://127.0.0.1:1/b", events: ["mark.created"] }, agent));
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(1)]);
    expect((await arrived).url).toBe("http://127.0.0.1:1/b");
    expect(recorder.deliveries.map((d) => d.url)).toEqual(["http://127.0.0.1:1/b"]);
  });

  it("swallows webhook delivery failures without failing publish", async () => {
    const recorder = recordingFetch(true);
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    await run(bus.registerWebhook({ url: "http://127.0.0.1:1/down", events: ["mark.created"] }, agent));
    const arrived = recorder.next();
    await expect(publishAll(bus, [markEvent(1)])).resolves.toBeUndefined();
    await arrived;
    expect(seqs(await take(bus.subscribe(0, null), 1))).toEqual([1]);
  });
});
