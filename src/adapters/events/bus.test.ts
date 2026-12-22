import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Fiber, Schema, Scope, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { DeskEvent } from "../../domain/api.ts";
import { CardId, InstanceId, MarkId } from "../../domain/board.ts";
import { MAX_FEEDBACK_CURSORS, MAX_WEBHOOKS_PER_BOARD, MAX_WEBHOOK_RESPONSE_BYTES } from "../../domain/limits.ts";
import type { EventBusShape } from "../../ports/events.ts";
import { recordingFetch, webhookReg } from "../../../test/fakes.ts";
import { makeEventBus, signStandardWebhook, signWebhookBody, type EventBusOptions } from "./bus.ts";
import { isAllowedWebhookUrl } from "../../domain/webhooks.ts";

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
  run(Effect.forEach(events, (event) => bus.publish(event), { discard: true }));
const take = (stream: Stream.Stream<DeskEvent>, n: number) => run(Stream.runCollect(Stream.take(stream, n)));
const seqs = (events: ReadonlyArray<DeskEvent>) => events.map((e) => e.seq);

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const scope of scopes.splice(0)) await run(Scope.close(scope, Exit.void));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    ),
  );
});
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-events-"));
  dirs.push(dir);
  return dir;
};

describe("adapters/events/bus", () => {
  it("only appends events that are not already in the board transaction", async () => {
    const appended: number[] = [];
    const bus = await open({
      eventLog: {
        append: (value) =>
          Effect.sync(() => {
            appended.push(value.seq);
          }),
        subscribe: () => Stream.empty,
        replay: () => Effect.succeed({ events: [], head: 0, floor: 0 }),
        cursors: Effect.succeed([]),
        saveCursor: () => Promise.resolve(),
      },
    });
    await run(bus.publish(event(1), "committed"));
    await run(bus.publish(event(2)));
    expect(appended).toEqual([2]);
  });

  it("saves a feedback cursor only when it moves forward", async () => {
    const saved: number[] = [];
    const bus = await open({
      eventLog: {
        append: () => Effect.void,
        subscribe: () => Stream.empty,
        replay: () => Effect.succeed({ events: [], head: 0, floor: 0 }),
        cursors: Effect.succeed([[agent, 4]]),
        saveCursor: async (_instance, seq) => {
          saved.push(seq);
        },
      },
    });
    for (const seq of [3, 4, 5, 5]) await run(bus.advanceFeedbackCursor(agent, seq));
    expect(saved).toEqual([5]);
  });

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

  it("persists the event log under boardDir and starts from its older feedback cursors", async () => {
    const boardDir = tempDir();
    writeFileSync(join(boardDir, "cursors.json"), '{"tri@mac":2}');
    const bus = await open({ boardDir });
    await publishAll(bus, [event(1), markEvent(2)]);
    expect(readFileSync(join(boardDir, "events.ndjson"), "utf8").trim().split("\n")).toHaveLength(2);

    expect(await run(bus.feedbackCursor(agent))).toBe(0);
    // Returns before the save, so a cancelled caller cannot be cut off after its cursor moved.
    Effect.runSync(bus.advanceFeedbackCursor(agent, 5));
    Effect.runSync(bus.advanceFeedbackCursor(agent, 3));
    expect(await run(bus.feedbackCursor(agent))).toBe(5);

    const reopened = await open({ boardDir });
    expect(await run(reopened.feedbackCursor(human))).toBe(2);
    expect(seqs(await take(reopened.subscribe(0, null), 2))).toEqual([1, 2]);
  });

  it("accepts tailnet destinations and blocks loopback by default to prevent Self-SSRF", async () => {
    const allowed = [
      "http://100.101.1.2/hook",
      "https://agent.tail1234.ts.net/hook",
      "http://[fd7a:115c:a1e0::1]/hook",
    ];
    const rejected = [
      "http://127.0.0.1:4242/auth/approve",
      "http://127.0.0.1:9000/hook",
      "http://localhost:9000/hook",
      "http://[::1]:9000/hook",
      "http://[::ffff:127.0.0.1]:9000/hook",
      "https://example.com/hook",
      "http://8.8.8.8/hook",
      "http://100.128.0.1/",
      "ftp://100.101.1.2/",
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
          message:
            "host is not 100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net, or an allowlisted host (loopback requires explicit allowlist and non-self port)",
        },
      ],
    });
    const selfSsrf = await run(
      Effect.flip(bus.registerWebhook(webhookReg("http://127.0.0.1:4242/auth/approve"), agent)),
    );
    expect(selfSsrf._tag).toBe("BadRequestError");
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
    await run(bus.registerWebhook(webhookReg("http://100.101.1.2/hook", { events: [...events] }), agent));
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

  it("drops every webhook of one instance and keeps the others", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    for (const path of ["a", "b"]) await run(bus.registerWebhook(webhookReg(`http://100.101.1.2/${path}`), agent));
    await run(bus.registerWebhook(webhookReg("http://100.101.1.2/kept"), human));
    await run(bus.dropWebhooks(agent));
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(1)]);
    expect((await arrived).url).toBe("http://100.101.1.2/kept");
    expect(recorder.deliveries).toHaveLength(1);
  });

  it("only lets the owner delete a webhook, and stops delivering once deleted", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    const first = await run(bus.registerWebhook(webhookReg("http://100.101.1.2/a"), agent));
    expect(await run(bus.deleteWebhook(first.id, human))).toBe(false);
    expect(await run(bus.deleteWebhook(first.id, agent))).toBe(true);
    expect(await run(bus.deleteWebhook(first.id, agent))).toBe(false);

    await run(bus.registerWebhook(webhookReg("http://100.101.1.2/b"), agent));
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(1)]);
    expect((await arrived).url).toBe("http://100.101.1.2/b");
    expect(recorder.deliveries.map((d) => d.url)).toEqual(["http://100.101.1.2/b"]);
  });

  it("swallows webhook delivery failures without failing publish", async () => {
    const recorder = recordingFetch(true);
    const bus = await open({ fetchImpl: recorder.fetchImpl });
    await run(bus.registerWebhook(webhookReg("http://100.101.1.2/down"), agent));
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
    expect(isAllowedWebhookUrl("http://127.0.0.1/r", hosts)).toBe(false);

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
        webhookReg("http://100.101.1.2/all", {
          events: ["card.written", "board.updated", "mark.updated", "mark.resolved"],
        }),
        agent,
      ),
    );
    expect(all.events).toEqual(["card.written", "board.updated", "mark.updated", "mark.resolved"]);
    const welcome = Schema.decodeSync(CardId)("welcome");
    await run(
      bus.registerWebhook(webhookReg("http://100.101.1.2/card", { events: ["card.written"], cardId: welcome }), agent),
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
    expect(typesAt("http://100.101.1.2/all")).toEqual([...types.slice(0, 8), "card.written"]);
    expect(typesAt("http://100.101.1.2/card")).toEqual(["card.reverted"]);
  });

  it("posts grok-routine trigger bodies with the routine's bearer token", async () => {
    const recorder = recordingFetch();
    const bus = await open({ fetchImpl: recorder.fetchImpl, boardId: "retry-flow" });
    const hook = await run(
      bus.registerWebhook(
        webhookReg("http://100.101.1.2/routine", { format: "grok-routine", bearerToken: "routine-key" }),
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
      bus.registerWebhook(webhookReg("http://100.101.1.2/mcp", { id: "sub_1", format: "mcp-events", secret }), agent),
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
    const first = await run(bus.registerWebhook(webhookReg("http://100.101.1.2/old", { id: "sub_x" }), agent));
    expect(first.createdAt).toBe(new Date(1_000_000).toISOString());
    const expiresAt = new Date(1_000_500).toISOString();
    const second = await run(
      bus.registerWebhook(webhookReg("http://100.101.1.2/new", { id: "sub_x", secret: "s3cret", expiresAt }), agent),
    );
    expect(second).toMatchObject({ id: "sub_x", secret: "s3cret", expiresAt });
    clock = 1_000_499;
    const arrived = recorder.next();
    await publishAll(bus, [markEvent(1)]);
    expect((await arrived).url).toBe("http://100.101.1.2/new");
    clock = 1_000_500;
    await publishAll(bus, [markEvent(2)]);
    expect(await run(bus.deleteWebhook("sub_x", agent))).toBe(false);
    const stale = webhookReg("http://100.101.1.2/stale", { id: "sub_y", expiresAt: new Date(1_000_000).toISOString() });
    await run(bus.registerWebhook(stale, agent));
    await publishAll(bus, [markEvent(3)]);
    expect(await run(bus.deleteWebhook("sub_y", agent))).toBe(false);
  });

  it("refuses HTTP redirects and resolves allowlisted localhost via default DNS lookup", async () => {
    const hits: string[] = [];
    let redirectHit = (): void => undefined;
    const sawRedirect = new Promise<void>((done) => {
      redirectHit = done;
    });
    const server = createServer((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/redirect") {
        redirectHit();
        res.writeHead(302, { Location: "/secret" });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as AddressInfo).port;
    const redirectBus = await open({
      allowedWebhookHosts: new Set(["127.0.0.1", "localhost"]),
      blockedWebhookPorts: new Set([4242, 4243]),
    });
    await run(redirectBus.registerWebhook(webhookReg(`http://127.0.0.1:${port}/redirect`), agent));
    await publishAll(redirectBus, [markEvent(1)]);
    await sawRedirect;
    await run(redirectBus.registerWebhook(webhookReg(`http://localhost:${port}/ok`), agent));
    await publishAll(redirectBus, [markEvent(2)]);
    while (!hits.includes("/ok")) await Effect.runPromise(Effect.yieldNow);
    expect(hits).not.toContain("/secret");
  });

  it("enforces DNS resolution checks before fetch and cancels oversized response bodies", async () => {
    const fetched: Array<{ readonly url: string; readonly redirect: RequestRedirect | undefined }> = [];
    let resolveTo: ReadonlyArray<string> = ["127.0.0.1"];
    let wakeDelivery = (): void => undefined;
    const nextDelivery = () =>
      new Promise<void>((done) => {
        wakeDelivery = done;
      });
    let cancelled = false;
    let exactCancelled = false;
    let hugeChunks = 0;
    let exactChunks = 0;
    const hugeResponses: Response[] = [];
    const customFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      fetched.push({ url: String(input), redirect: init?.redirect });
      wakeDelivery();
      if (String(input).endsWith("/huge")) {
        const res = new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                hugeChunks += 1;
                controller.enqueue(new Uint8Array(MAX_WEBHOOK_RESPONSE_BYTES / 2 + 1));
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
        );
        hugeResponses.push(res);
        return res;
      }
      if (String(input).endsWith("/exact")) {
        return new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                exactChunks += 1;
                controller.enqueue(new Uint8Array(MAX_WEBHOOK_RESPONSE_BYTES / 2));
              },
              cancel() {
                exactCancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
        );
      }
      if (String(input).endsWith("/empty")) return new Response(null, { status: 204 });
      return new Response("ok", { status: 200 });
    };
    let lookups = 0;
    const dnsBus = await open({
      fetchImpl: customFetch,
      allowedWebhookHosts: new Set(["hooks.grok.example"]),
      lookupIp: async () => {
        lookups += 1;
        return resolveTo;
      },
    });
    await run(dnsBus.registerWebhook(webhookReg("https://hooks.grok.example/hook"), agent));
    await run(dnsBus.registerWebhook(webhookReg("https://hooks.grok.example/huge"), agent));
    await run(dnsBus.registerWebhook(webhookReg("https://hooks.grok.example/exact"), agent));
    await run(dnsBus.registerWebhook(webhookReg("https://hooks.grok.example/empty"), agent));
    let expectedLookups = 0;
    for (const badIps of [["127.0.0.1"], ["::ffff:169.254.169.254"], ["93.184.216.34", "169.254.169.254"], []]) {
      resolveTo = badIps;
      expectedLookups += 4;
      await publishAll(dnsBus, [markEvent(1)]);
      while (lookups < expectedLookups) await Effect.runPromise(Effect.yieldNow);
    }
    expect(fetched).toEqual([]);
    resolveTo = ["93.184.216.34"];
    const waited = nextDelivery();
    await publishAll(dnsBus, [markEvent(2)]);
    await waited;
    while (fetched.length < 4) await Effect.runPromise(Effect.yieldNow);
    while (!cancelled || !exactCancelled || hugeResponses[0]?.body?.locked === true) {
      await Effect.runPromise(Effect.yieldNow);
    }
    expect(fetched.every((entry) => entry.redirect === "error")).toBe(true);
    expect(fetched.map((entry) => entry.url).sort()).toEqual([
      "https://hooks.grok.example/empty",
      "https://hooks.grok.example/exact",
      "https://hooks.grok.example/hook",
      "https://hooks.grok.example/huge",
    ]);
    expect(cancelled).toBe(true);
    expect(exactCancelled).toBe(true);
    expect(hugeChunks).toBe(2);
    expect(exactChunks).toBe(2);
    expect(hugeResponses[0]?.body?.locked).toBe(false);
  });

  it("caps webhooks per board at MAX_WEBHOOKS_PER_BOARD and bounds feedback cursors", async () => {
    let clock = 1_000_000;
    const bus = await open({ now: () => clock });
    for (let i = 0; i < MAX_WEBHOOKS_PER_BOARD; i += 1) {
      await run(
        bus.registerWebhook(
          webhookReg(`http://100.101.1.2/h${i}`, {
            id: `wh_${i}`,
            expiresAt: i === 0 ? new Date(clock + 100).toISOString() : null,
          }),
          agent,
        ),
      );
    }
    // Upserting an existing id while full succeeds.
    await expect(
      run(bus.registerWebhook(webhookReg("http://100.101.1.2/updated", { id: "wh_1" }), agent)),
    ).resolves.toMatchObject({ id: "wh_1" });
    // Registering a 33rd unique webhook fails.
    const fullErr = await run(
      Effect.flip(bus.registerWebhook(webhookReg("http://100.101.1.2/overflow", { id: "wh_extra" }), agent)),
    );
    expect(fullErr).toMatchObject({
      _tag: "BadRequestError",
      message: `maximum of ${MAX_WEBHOOKS_PER_BOARD} webhooks per board reached`,
    });
    // Expiring one frees its slot.
    clock += 100;
    await expect(
      run(bus.registerWebhook(webhookReg("http://100.101.1.2/freed", { id: "wh_extra" }), agent)),
    ).resolves.toMatchObject({ id: "wh_extra" });

    // Feedback cursors cap at MAX_FEEDBACK_CURSORS, refreshing active instances and evicting the oldest.
    for (let i = 0; i < MAX_FEEDBACK_CURSORS; i += 1) {
      await run(bus.advanceFeedbackCursor(iid(`bot${i}@vps`), i + 1));
    }
    expect(await run(bus.feedbackCursor(iid("bot0@vps")))).toBe(1);
    await run(bus.advanceFeedbackCursor(iid("bot0@vps"), 999));
    await run(bus.advanceFeedbackCursor(iid(`bot${MAX_FEEDBACK_CURSORS}@vps`), MAX_FEEDBACK_CURSORS + 1));
    expect(await run(bus.feedbackCursor(iid("bot0@vps")))).toBe(999);
    expect(await run(bus.feedbackCursor(iid("bot1@vps")))).toBe(0);
    expect(await run(bus.feedbackCursor(iid(`bot${MAX_FEEDBACK_CURSORS}@vps`)))).toBe(MAX_FEEDBACK_CURSORS + 1);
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
