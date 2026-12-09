import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Fiber, Schema, Scope, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { DeskEvent } from "../../domain/api.ts";
import { CardId, InstanceId, MarkId } from "../../domain/board.ts";
import type { EventBusShape } from "../../ports/events.ts";
import { recordingFetch, webhookReg } from "../../../test/fakes.ts";
import { createHmac } from "node:crypto";
import {
  isAllowedWebhookUrl,
  makeEventBus,
  signStandardWebhook,
  signWebhookBody,
  type EventBusOptions,
} from "./bus.ts";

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
    expect(allowed.filter((url) => isAllowedWebhookUrl(url))).toEqual(allowed);
    expect(rejected.filter((url) => isAllowedWebhookUrl(url))).toEqual([]);

    const bus = await open();
    const error = await run(Effect.flip(bus.registerWebhook(webhookReg("https://example.com/x"), agent)));
    expect(error).toMatchObject({
      _tag: "BadRequestError",
      issues: [
        {
          path: "url",
          message: "host is not loopback, 100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net, or an allowlisted https host",
        },
      ],
    });
  });

  it("posts HMAC-signed mark.created payloads to registered webhooks only", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const hook = await run(bus.registerWebhook(webhookReg("http://100.101.1.2/hook"), agent));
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

  it("never wakes webhooks for an agent's sticky-note edits or resolves", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const events = ["mark.created", "mark.updated", "mark.resolved"] as const;
    await run(bus.registerWebhook(webhookReg("http://127.0.0.1:1/hook", { events: [...events] }), agent));
    const arrived = recorder.next();
    const note = (seq: number, type: DeskEvent["type"]) => ({
      ...markEvent(seq),
      type,
      instance: agent,
      authorKind: "agent" as const,
    });
    await publishAll(bus, [
      note(1, "mark.updated"),
      note(2, "mark.resolved"),
      { ...markEvent(3), type: "mark.resolved" },
    ]);
    expect(JSON.parse((await arrived).body)).toMatchObject({ seq: 3, type: "mark.resolved" });
    expect(recorder.deliveries).toHaveLength(1);
  });

  it("only lets the owner delete a webhook, and stops delivering once deleted", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const first = await run(bus.registerWebhook(webhookReg("http://127.0.0.1:1/a"), agent));
    expect(await run(bus.deleteWebhook(first.id, human))).toBe(false);
    expect(await run(bus.deleteWebhook(first.id, agent))).toBe(true);
    expect(await run(bus.deleteWebhook(first.id, agent))).toBe(false);

    await run(bus.registerWebhook(webhookReg("http://127.0.0.1:1/b"), agent));
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(1)]);
    expect((await arrived).url).toBe("http://127.0.0.1:1/b");
    expect(recorder.deliveries.map((d) => d.url)).toEqual(["http://127.0.0.1:1/b"]);
  });

  it("swallows webhook delivery failures without failing publish", async () => {
    const recorder = recordingFetch(true);
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    await run(bus.registerWebhook(webhookReg("http://127.0.0.1:1/down"), agent));
    const arrived = recorder.next();
    await expect(publishAll(bus, [markEvent(1)])).resolves.toBeUndefined();
    await arrived;
    expect(seqs(await take(bus.subscribe(0, null), 1))).toEqual([1]);
  });

  it("admits allowlisted HTTPS hosts by DNS name only, never plain http or IP literals", async () => {
    const hosts = new Set(["hooks.grok.example", "169.254.169.254", "fe80::1"]);
    expect(isAllowedWebhookUrl("https://hooks.grok.example/r", hosts)).toBe(true);
    expect(isAllowedWebhookUrl("https://HOOKS.grok.example/r", hosts)).toBe(true);
    expect(isAllowedWebhookUrl("https://hooks.grok.example/r")).toBe(false);
    expect(isAllowedWebhookUrl("http://hooks.grok.example/r", hosts)).toBe(false);
    expect(isAllowedWebhookUrl("https://other.example/r", hosts)).toBe(false);
    expect(isAllowedWebhookUrl("https://169.254.169.254/latest", hosts)).toBe(false);
    expect(isAllowedWebhookUrl("https://[fe80::1]/r", hosts)).toBe(false);
    expect(isAllowedWebhookUrl("http://127.0.0.1/r", hosts)).toBe(true);

    const bus = await open({ allowedWebhookHosts: new Set(["hooks.grok.example"]) });
    const hook = await run(bus.registerWebhook(webhookReg("https://hooks.grok.example/r"), agent));
    expect(hook.url).toBe("https://hooks.grok.example/r");
    const error = await run(Effect.flip(bus.registerWebhook(webhookReg("https://evil.example/r"), agent)));
    expect(error.message).toContain("DESK_WEBHOOK_ALLOWED_HOSTS");
  });

  it("maps board events onto the five webhook events and filters by card", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const all = await run(
      bus.registerWebhook(
        webhookReg("http://127.0.0.1:1/all", {
          events: ["card.written", "board.updated", "mark.updated", "mark.resolved"],
        }),
        agent,
      ),
    );
    expect(all.events).toEqual(["card.written", "board.updated", "mark.updated", "mark.resolved"]);
    const welcome = Schema.decodeSync(CardId)("welcome");
    await run(
      bus.registerWebhook(webhookReg("http://127.0.0.1:1/card", { events: ["card.written"], cardId: welcome }), agent),
    );
    const types = [
      "card.reverted",
      "card.placed",
      "card.deleted",
      "palette.changed",
      "canvas.updated",
      "board.restored",
      "mark.updated",
      "mark.resolved",
      "mark.acked",
      "workspace.updated",
    ] as const;
    await publishAll(bus, [
      ...types.map((type, i) => event(i + 1, { type })),
      event(11, { cardId: Schema.decodeSync(CardId)("other") }),
    ]);
    await recorder.count(10);
    const typesAt = (url: string) =>
      recorder.deliveries.filter((d) => d.url === url).map((d) => d.headers["x-desk-event"]);
    expect(typesAt("http://127.0.0.1:1/all")).toEqual([...types.slice(0, 8), "card.written"]);
    expect(typesAt("http://127.0.0.1:1/card")).toEqual(["card.reverted"]);
  });

  it("posts grok-routine trigger bodies with the routine's bearer token", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl, boardId: "retry-flow" });
    const hook = await run(
      bus.registerWebhook(
        webhookReg("http://127.0.0.1:1/routine", { format: "grok-routine", bearerToken: "routine-key" }),
        agent,
      ),
    );
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(3)]);
    const delivery = await arrived;
    expect(JSON.parse(delivery.body)).toEqual({
      event: "mark.created",
      boardId: "retry-flow",
      cardId: null,
      markId: "m3",
      summary: "tri@mac mark.created mark m3 (board retry-flow)",
      payload: markEvent(3),
    });
    expect(delivery.headers).toMatchObject({
      authorization: "Bearer routine-key",
      "x-desk-signature-256": signWebhookBody(hook.secret, delivery.body),
    });
    expect(delivery.headers["content-type"]).toBe("application/json");
  });

  it("signs SEP-3415 deliveries with Standard Webhooks headers and the board's main id by default", async () => {
    const recorder = recordingFetch();
    const secret = `whsec_${Buffer.alloc(24, 7).toString("base64")}`;
    const bus = await open({ fetchImpl: recorder.fetchImpl, now: () => 1_739_980_800_999 });
    await run(
      bus.registerWebhook(webhookReg("http://127.0.0.1:1/mcp", { id: "sub_1", format: "mcp-events", secret }), agent),
    );
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(4)]);
    const delivery = await arrived;
    expect(JSON.parse(delivery.body)).toEqual({
      eventId: "main:4",
      name: "draugh.mark.created",
      timestamp: "2026-01-15T10:00:00.000Z",
      data: {
        boardId: "main",
        seq: 4,
        type: "mark.created",
        instance: "tri@mac",
        authorKind: null,
        cardId: null,
        markId: "m4",
        summary: "tri@mac mark.created mark m4 (board main)",
      },
      cursor: null,
    });
    const id = delivery.headers["webhook-id"] ?? "";
    expect(id).toMatch(/^msg_[0-9a-f]{24}$/);
    expect(delivery.headers["webhook-timestamp"]).toBe("1739980800");
    const expected = createHmac("sha256", Buffer.alloc(24, 7))
      .update(`${id}.1739980800.${delivery.body}`)
      .digest("base64");
    expect(delivery.headers["webhook-signature"]).toBe(`v1,${expected}`);
    expect(signStandardWebhook(secret, id, 1_739_980_800, delivery.body)).toBe(`v1,${expected}`);
    expect(delivery.headers["x-mcp-subscription-id"]).toBe("sub_1");
    expect(delivery.headers).not.toHaveProperty("authorization");
    expect(delivery.headers).not.toHaveProperty("x-desk-signature-256");
  });

  it("upserts by id and drops hooks once they expire", async () => {
    const recorder = recordingFetch();
    let clock = 1_000_000;
    const bus = await open({ fetchImpl: recorder.fetchImpl, now: () => clock });
    const first = await run(bus.registerWebhook(webhookReg("http://127.0.0.1:1/old", { id: "sub_x" }), agent));
    expect(first.createdAt).toBe(new Date(1_000_000).toISOString());
    const expiresAt = new Date(1_000_500).toISOString();
    const second = await run(
      bus.registerWebhook(webhookReg("http://127.0.0.1:1/new", { id: "sub_x", secret: "s3cret", expiresAt }), agent),
    );
    expect(second).toMatchObject({ id: "sub_x", secret: "s3cret", expiresAt });
    clock = 1_000_499;
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(1)]);
    expect((await arrived).url).toBe("http://127.0.0.1:1/new");
    clock = 1_000_500;
    await publishAll(bus, [markEvent(2)]);
    expect(await run(bus.deleteWebhook("sub_x", agent))).toBe(false);
    const stale = webhookReg("http://127.0.0.1:1/stale", { id: "sub_y", expiresAt: new Date(1_000_000).toISOString() });
    await run(bus.registerWebhook(stale, agent));
    await publishAll(bus, [markEvent(3)]);
    expect(await run(bus.deleteWebhook("sub_y", agent))).toBe(false);
  });

  it("replays the retained backlog with its head and eviction floor", async () => {
    const bus = await open({ bufferSize: 2 });
    expect(await run(bus.replay(0))).toEqual({ events: [], head: 0, floor: 0 });
    await publishAll(bus, [event(1), event(2)]);
    expect(await run(bus.replay(0))).toEqual({ events: [event(1), event(2)], head: 2, floor: 0 });
    await publishAll(bus, [event(3)]);
    expect(await run(bus.replay(2))).toEqual({ events: [event(3)], head: 3, floor: 1 });
    const resumed = await open({ bufferSize: 5 });
    await publishAll(resumed, [event(4)]);
    expect(await run(resumed.replay(0))).toEqual({ events: [event(4)], head: 4, floor: 3 });
    const empty = await open({ bufferSize: 0 });
    await publishAll(empty, [event(5)]);
    expect(await run(empty.replay(0))).toEqual({ events: [], head: 0, floor: 0 });
  });
});
