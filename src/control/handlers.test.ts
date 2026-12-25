import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  fakePng,
  humanCaller,
  makeCard,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeEvent,
  mid,
  iid,
  webhookReg,
} from "../../test/fakes.ts";
import { DESIGN_GUIDE_MARKDOWN, httpStatusForError, type Caller, type DeskApiHandlers } from "../domain/api.ts";
import { baseVersionOf } from "../domain/board-ids.ts";
import type { CardRecord } from "../domain/board.ts";
import { MAX_CARD_BYTES } from "../domain/limits.ts";
import { toApiErrorEnvelope, type DeskError } from "../ports/errors.ts";
import { makeAuthHandlers, makeDeskApiHandlers } from "./handlers.ts";

const humans = new Map([["100.64.0.1", iid("tri@mac")]]);

const harness = (cards: ReadonlyArray<CardRecord> = []) => {
  const git = makeFakeBoardStore({ cards });
  const capture = makeFakeCapture();
  const bus = makeFakeEventBus();
  const layer = Layer.mergeAll(git.layer, capture.layer, bus.layer, makeFakeAuthStore(humans).layer);
  const handlers = Effect.runSync(Effect.provide(makeDeskApiHandlers({ getHeldConnections: () => 3 }), layer));
  return { handlers, capture, bus };
};

const wireError = async (promise: Promise<unknown>) => {
  const error: DeskError = await promise.then(
    () => {
      throw new Error("expected the handler to reject");
    },
    (cause: DeskError) => cause,
  );
  const envelope = toApiErrorEnvelope(error);
  return { status: httpStatusForError(envelope.error.code), ...envelope.error };
};

const put = (h: DeskApiHandlers, content: string, key: string, caller: Caller = agentCaller) =>
  h.putCard(cid("doc"), { kind: "md", content, baseVersion: null, idempotencyKey: key }, caller);

describe("control/handlers makeDeskApiHandlers", () => {
  it("reports health with board, capture, and held-connection state", async () => {
    const { handlers, capture } = harness([makeCard("a")]);
    capture.status = "busy";
    expect(await handlers.health()).toEqual({
      status: "ok",
      head: expect.any(String),
      seq: 1,
      palette: "night",
      capture: "busy",
      heldConnections: 3,
    });
  });

  it("serves the design guide markdown", async () => {
    const { handlers } = harness();
    expect(await handlers.designGuide()).toEqual({ markdown: DESIGN_GUIDE_MARKDOWN });
  });

  it("rejects with DeskErrors that map to 403, 404, 409, and 413 envelopes", async () => {
    const { handlers } = harness([makeCard("doc")]);
    expect(await wireError(handlers.setPalette({ palette: "light" }, agentCaller))).toMatchObject({
      status: 403,
      code: "forbidden",
    });
    expect(
      await wireError(
        handlers.revertCard({ cardId: cid("doc"), targetSha: "abcdef1", idempotencyKey: "k" }, agentCaller),
      ),
    ).toMatchObject({ status: 404, code: "not_found" });
    expect(await wireError(put(handlers, "v2", "k1"))).toMatchObject({
      status: 409,
      code: "conflict",
      currentBaseVersion: baseVersionOf("<main>doc</main>"),
    });
    expect(await wireError(put(handlers, "x".repeat(MAX_CARD_BYTES + 1), "k2"))).toMatchObject({
      status: 413,
      code: "payload_too_large",
    });
  });

  it("writes cards while capture is offline and only the PNG route 503s", async () => {
    const { handlers, capture } = harness();
    capture.status = "offline";
    expect((await put(handlers, "hello", "k1")).rev).toBe(1);
    expect(await wireError(handlers.getCardPng(cid("doc")))).toMatchObject({ status: 503, code: "unavailable" });
    capture.status = "ready";
    expect(await handlers.getCardPng(cid("doc"))).toEqual(fakePng("card:doc:night"));
  });

  it("piggybacks a human mark once across writes, then delivers the next one", async () => {
    const { handlers } = harness();
    const target = { cardId: null, x: 0, y: 0, w: 1, h: 1 };
    const mark = { text: "fix", target, anchor: { x: 0, y: 0 }, strokes: [], shapes: [] };
    const m1 = await handlers.createMark(mark, humanCaller);
    const first = await put(handlers, "1", "k1");
    expect(first.userFeedback?.map((m) => m.id)).toEqual([m1.id]);
    const second = await handlers.putCard(
      cid("doc"),
      { kind: "md", content: "2", baseVersion: first.baseVersion, idempotencyKey: "k2" },
      agentCaller,
    );
    expect(second.userFeedback).toEqual([]);
    const m2 = await handlers.createMark(mark, humanCaller);
    const third = await handlers.patchCardFrame(cid("doc"), { x: 10 }, agentCaller);
    expect(third?.userFeedback?.map((m) => m.id)).toEqual([m2.id]);
    const ack = await handlers.ackMark(m1.id, { status: "addressed" }, agentCaller);
    expect(ack?.userFeedback).toEqual([]);
    expect(await handlers.resolveMark(m1.id, humanCaller)).toMatchObject({ status: "resolved" });
    expect((await handlers.listMarks({ status: "all" }, agentCaller)).items).toHaveLength(2);
  });

  it("checks read access before looking up a Card for layout inspection", async () => {
    const { handlers, capture } = harness([makeCard("doc")]);
    const denied: Caller = { ...agentCaller, scopes: new Set(["write"]) };
    for (const id of ["doc", "absent"]) {
      expect(await wireError(handlers.inspectCardLayout(cid(id), {}, denied))).toMatchObject({ status: 403 });
    }
    expect(capture.renders).toEqual([]);
  });

  it("routes reads, history, test card, crops, and palette through the control layer", async () => {
    const { handlers } = harness([makeCard("a")]);
    expect((await handlers.snapshot({}, agentCaller)).cards.map((c) => c.id)).toEqual(["a"]);
    expect(await handlers.getCard(cid("missing"), {}, agentCaller)).toBeNull();
    expect((await handlers.getCard(cid("a"), { raw: true }, agentCaller))?.content).toBe("<main>a</main>");
    const [revision] = (await handlers.cardHistory(cid("a"), { limit: 1 })) ?? [];
    expect(revision).toBeDefined();
    expect(await handlers.cardContentAt(cid("a"), revision?.sha ?? "")).toBe("<main>a</main>");
    expect((await handlers.sendTestCard(agentCaller)).id).toBe("welcome");
    expect(await handlers.getMarkCropPng(mid("m9"))).toBeNull();
    expect(await handlers.setPalette({ palette: "black" }, humanCaller)).toEqual({ palette: "black", seq: 3 });
  });

  it("streams backlog events from other instances for agents, every event for human tabs, and enforces read scope", async () => {
    const { handlers } = harness();
    await handlers.setPalette({ palette: "light" }, humanCaller);
    await put(handlers, "mine", "k1");
    const agentStream = handlers.subscribeEvents(0, agentCaller)[Symbol.asyncIterator]();
    expect((await agentStream.next()).value).toMatchObject({
      type: "palette.changed",
      instance: "tri@mac",
      authorKind: "human",
      seq: 1,
    });
    await agentStream.return?.();
    const humanStream = handlers.subscribeEvents(0, humanCaller, { includeSelf: true })[Symbol.asyncIterator]();
    expect((await humanStream.next()).value).toMatchObject({
      type: "palette.changed",
      instance: "tri@mac",
      authorKind: "human",
      seq: 1,
    });
    expect((await humanStream.next()).value).toMatchObject({
      type: "card.written",
      instance: "codex@vps-1",
      authorKind: "agent",
      seq: 2,
    });
    await humanStream.return?.();
    const humanSkipped = handlers.subscribeEvents(0, humanCaller)[Symbol.asyncIterator]();
    expect((await humanSkipped.next()).value).toMatchObject({
      type: "card.written",
      instance: "codex@vps-1",
      authorKind: "agent",
      seq: 2,
    });
    await humanSkipped.return?.();
    const blocked = handlers.subscribeEvents(0, { ...agentCaller, scopes: new Set() })[Symbol.asyncIterator]();
    await expect(blocked.next()).rejects.toMatchObject({ _tag: "ForbiddenError" });
  });

  it("registers and deletes webhooks behind the webhooks scope", async () => {
    const { handlers } = harness();
    const req = { url: "http://100.64.0.9:9000/hook", events: ["mark.created" as const] };
    expect(await wireError(handlers.registerWebhook(req, agentCaller))).toMatchObject({ status: 403 });
    const hook = await handlers.registerWebhook(req, humanCaller);
    expect(hook).toMatchObject({ url: req.url, instance: "tri@mac" });
    expect(await wireError(handlers.deleteWebhook(hook.id, agentCaller))).toMatchObject({ status: 403 });
    expect(await handlers.deleteWebhook(hook.id, humanCaller)).toEqual({ deleted: true });
    expect(await handlers.deleteWebhook(hook.id, humanCaller)).toEqual({ deleted: false });
  });

  it("never echoes a webhook's bearer token, and subscribes registrations as given", async () => {
    const { handlers, bus } = harness();
    const routine = { url: "http://100.64.0.9/r", events: ["card.written" as const], bearerToken: "routine-key" };
    const hook = await handlers.registerWebhook({ ...routine, format: "grok-routine" }, humanCaller);
    expect(hook).not.toHaveProperty("bearerToken");
    expect(hook).toMatchObject({ format: "grok-routine", events: ["card.written"] });
    expect(bus.webhooks.get(hook.id)?.bearerToken).toBe("routine-key");

    const reg = { ...webhookReg("http://100.64.0.9/s"), id: "sub_1", format: "mcp-events" as const, secret: "whsec_x" };
    expect(await wireError(handlers.subscribeWebhook(reg, agentCaller))).toMatchObject({ status: 403 });
    expect(await handlers.subscribeWebhook(reg, humanCaller)).toEqual({
      id: "sub_1",
      url: "http://100.64.0.9/s",
      events: ["mark.created"],
      format: "mcp-events",
      secret: "whsec_x",
      cardId: null,
      expiresAt: null,
      instance: "tri@mac",
      createdAt: "2026-01-15T10:00:00.000Z",
    });
  });

  it("replays retained events behind the read scope, skipping an agent's own", async () => {
    const { handlers, bus } = harness();
    const mine = makeEvent(1);
    const theirs = makeEvent(2, { instance: humanCaller.instance, type: "mark.created" });
    await Effect.runPromise(Effect.forEach([mine, theirs], (event) => bus.shape.publish(event), { discard: true }));
    expect(await handlers.replayEvents(0, agentCaller)).toEqual({ events: [theirs], head: 2, floor: 0 });
    expect(await handlers.replayEvents(0, humanCaller)).toEqual({ events: [mine, theirs], head: 2, floor: 0 });
    expect(await handlers.replayEvents(1, humanCaller)).toMatchObject({ events: [theirs] });
    const blind = { ...agentCaller, scopes: new Set<never>() };
    expect(await wireError(handlers.replayEvents(0, blind))).toMatchObject({ status: 403 });
  });
});

describe("control/handlers makeAuthHandlers", () => {
  it("runs device-code enrollment end to end and resolves callers", async () => {
    const auth = Effect.runSync(Effect.provide(makeAuthHandlers, makeFakeAuthStore(humans).layer));
    const ticket = await auth.enroll({ name: "codex", label: "vps-1", host: "vps", requestedScopes: ["read"] });
    expect(await auth.pollEnrollment(ticket.enrollmentId)).toEqual({ status: "pending" });
    expect(await wireError(auth.approve({ userCode: ticket.userCode, scopes: ["read"] }, agentCaller))).toMatchObject({
      status: 403,
    });
    await auth.approve({ userCode: ticket.userCode, scopes: ["read"] }, humanCaller);
    const approved = await auth.pollEnrollment(ticket.enrollmentId, 0);
    if (approved.status !== "approved") throw new Error(`expected approved, got ${approved.status}`);
    expect(await auth.verifyBearer(approved.token)).toMatchObject({ kind: "agent", instance: "codex@vps-1" });
    expect(await auth.verifyBearer("bogus")).toBeNull();
    expect(await auth.whois("100.64.0.1")).toMatchObject({ kind: "human", instance: "tri@mac" });
    expect(await auth.whois("100.64.0.2")).toBeNull();
    expect((await auth.listGrants(humanCaller)).map((g) => g.instance)).toEqual(["codex@vps-1"]);
    expect(await auth.revoke({ instance: iid("codex@vps-1") }, humanCaller)).toEqual({ revoked: true });
    expect(await auth.verifyBearer(approved.token)).toBeNull();
  });
});
