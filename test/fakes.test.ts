import { Effect, Exit, Fiber, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { baseVersionOf } from "../src/domain/board.ts";
import { AuthStore } from "../src/ports/auth.ts";
import { CaptureService } from "../src/ports/capture.ts";
import { EventBus } from "../src/ports/events.ts";
import { GitBoardStore, type CommitCardInput } from "../src/ports/git-store.ts";
import { XHydrator } from "../src/ports/hydrator.ts";
import { DesignLinter } from "../src/ports/linter.ts";
import {
  FIXED_NOW,
  agentCaller,
  cid,
  fakePng,
  humanCaller,
  iid,
  makeCard,
  makeEvent,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeGitStore,
  makeFakeHydrator,
  makeFakeLinter,
  makeMark,
  makeXPostSnapshot,
  mid,
  tid,
} from "./fakes.ts";

const commitInput = (overrides: Partial<CommitCardInput> = {}): CommitCardInput => ({
  id: cid("hero"),
  kind: "html",
  title: "Hero",
  content: "<main>v1</main>",
  baseVersion: null,
  frame: undefined,
  edges: undefined,
  message: "create hero",
  author: agentCaller.instance,
  idempotencyKey: "k1",
  ...overrides,
});

describe("test/fakes", () => {
  it("exposes human and agent caller fixtures", () => {
    expect(humanCaller.kind).toBe("human");
    expect([...humanCaller.scopes]).toEqual(["read", "write", "ingest", "webhooks"]);
    expect(agentCaller).toMatchObject({ kind: "agent", instance: "codex@vps-1" });
    expect([...agentCaller.scopes]).toEqual(["read", "write"]);
  });

  it("git store enforces baseVersion preconditions and versions every commit", async () => {
    const git = makeFakeGitStore();
    const program = Effect.gen(function* () {
      const store = yield* GitBoardStore;
      const v1 = yield* store.commitCard(commitInput());
      const replay = yield* store.commitCard(commitInput());
      const stale = yield* Effect.exit(store.commitCard(commitInput({ idempotencyKey: "k2" })));
      const v2 = yield* store.commitCard(
        commitInput({ content: "<main>v2</main>", baseVersion: v1.baseVersion, idempotencyKey: "k2", edges: [] }),
      );
      const mismatch = yield* Effect.exit(store.commitCard(commitInput({ content: "other", idempotencyKey: "k2" })));
      const history = yield* store.history(cid("hero"), 10);
      return { v1, replay, stale, v2, mismatch, history };
    });
    const { v1, replay, stale, v2, mismatch, history } = await Effect.runPromise(Effect.provide(program, git.layer));
    expect(v1).toMatchObject({ rev: 1, seq: 1, baseVersion: baseVersionOf("<main>v1</main>"), updatedAt: FIXED_NOW });
    expect(replay).toEqual(v1);
    expect(Exit.isFailure(stale) && JSON.stringify(stale.cause)).toContain(v1.baseVersion);
    expect(v2).toMatchObject({ rev: 2, seq: 2, frame: v1.frame });
    expect(Exit.isFailure(mismatch) && JSON.stringify(mismatch.cause)).toContain("Idempotency-Key reused");
    expect(history?.map((r) => [r.label, r.baseVersion])).toEqual([
      ["v2", v2.baseVersion],
      ["v1", v1.baseVersion],
    ]);
    expect(history?.[0]?.message).toBe("create hero");
    expect(await Effect.runPromise(git.shape.history(cid("nope"), 5))).toBeNull();
    expect(await Effect.runPromise(git.shape.history(cid("hero"), 1))).toHaveLength(1);
  });

  it("git store places, reverts, and tracks marks, palette, and seq", async () => {
    const seeded = makeCard("notes", { seq: 4 });
    const git = makeFakeGitStore({ cards: [seeded], marks: [makeMark("m1", { seq: 5 })] });
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

    const placed = await run(
      git.shape.placeCard(cid("notes"), { x: 50, edges: [{ from: cid("a"), to: cid("notes") }] }, humanCaller.instance),
    );
    expect(placed).toMatchObject({ seq: 6, rev: 1, frame: { ...seeded.frame, x: 50 }, author: "tri@mac" });
    expect(await run(git.shape.placeCard(cid("ghost"), { x: 1 }, humanCaller.instance))).toBeNull();

    const v2 = await run(
      git.shape.commitCard(commitInput({ id: cid("notes"), content: "v2", baseVersion: seeded.baseVersion })),
    );
    const firstSha = (await run(git.shape.history(cid("notes"), 50)))?.at(-1)?.sha ?? "";
    const revert = { cardId: cid("notes"), targetSha: firstSha, author: agentCaller.instance, idempotencyKey: "r1" };
    const reverted = await run(git.shape.revertCard(revert));
    expect(reverted).toMatchObject({ rev: v2.rev + 1, content: seeded.content, frame: placed?.frame });
    expect(await run(git.shape.revertCard(revert))).toEqual(reverted);
    expect(await run(git.shape.revertCard({ ...revert, targetSha: "deadbeef" }))).toBeNull();
    expect(await run(git.shape.getCard(cid("notes")))).toEqual(reverted);
    expect(await run(git.shape.getCard(cid("ghost")))).toBeNull();

    const nextId = await run(git.shape.nextMarkId());
    expect(nextId).toBe("m2");
    const { seq: _seq, ...draft } = makeMark("m2");
    const saved = await run(git.shape.saveMark(draft));
    expect(saved.seq).toBe(9);
    expect(await run(git.shape.getMark(mid("m2")))).toEqual(saved);
    expect(await run(git.shape.getMark(mid("m9")))).toBeNull();
    expect(await run(git.shape.setPalette("light", humanCaller.instance))).toBe(10);

    const board = await run(git.shape.snapshot());
    expect(board).toMatchObject({ seq: 10, palette: "light", edges: [{ from: "a", to: "notes" }] });
    expect(board.head).toMatch(/^[0-9a-f]{40}$/);
    expect(board.cards.map((c) => c.id)).toEqual(["notes"]);
    expect(board.marks.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("capture renders deterministic PNGs and fails while offline", async () => {
    const capture = makeFakeCapture();
    const card = makeCard("hero");
    const program = Effect.gen(function* () {
      const svc = yield* CaptureService;
      return [
        yield* svc.status(),
        yield* svc.renderCard(card, "night"),
        yield* svc.renderMarkCrop(makeMark("m1"), null, "black"),
      ] as const;
    });
    const [status, png, crop] = await Effect.runPromise(Effect.provide(program, capture.layer));
    expect(status).toBe("ready");
    expect(png).toEqual(fakePng("card:hero:night"));
    expect(crop).toEqual(fakePng("mark:m1:floor:black"));
    expect(await Effect.runPromise(capture.shape.renderMarkCrop(makeMark("m2"), card, "light"))).toEqual(
      fakePng("mark:m2:hero:light"),
    );
    capture.status = "offline";
    expect(capture.status).toBe("offline");
    expect(Exit.isFailure(await Effect.runPromiseExit(capture.shape.renderCard(card, "night")))).toBe(true);
    expect(capture.renders).toEqual(["card:hero:night", "mark:m1:floor:black", "mark:m2:hero:light"]);
  });

  it("hydrator serves known snapshots and records calls", async () => {
    const hydrator = makeFakeHydrator([makeXPostSnapshot("123", { text: "hello" })]);
    const ref = { id: tid("123"), url: "https://x.com/alice/status/123", authorHandle: "alice" };
    const program = Effect.gen(function* () {
      return yield* (yield* XHydrator).hydrate(ref, { includeThread: true });
    });
    expect(await Effect.runPromise(Effect.provide(program, hydrator.layer))).toMatchObject({
      id: "123",
      text: "hello",
    });
    const missing = await Effect.runPromiseExit(
      hydrator.shape.hydrate({ ...ref, id: tid("9") }, { includeThread: false }),
    );
    expect(Exit.isFailure(missing)).toBe(true);
    expect(hydrator.calls).toEqual([
      { id: "123", includeThread: true },
      { id: "9", includeThread: false },
    ]);
  });

  it("linter runs the real card contract unless a report is forced", async () => {
    const htmlTarget = { kind: "html", source: "", fileName: "hero.html", frameW: 640, heightMode: "auto" } as const;
    const real = makeFakeLinter();
    const program = Effect.gen(function* () {
      return yield* (yield* DesignLinter).lint({ ...htmlTarget, source: `<p style="color:#fff">x</p>` });
    });
    expect((await Effect.runPromise(Effect.provide(program, real.layer))).errorCount).toBe(1);
    expect(real.calls).toEqual([{ ...htmlTarget, source: `<p style="color:#fff">x</p>` }]);
    const forced = { ruleset: "forced", errorCount: 0, warnCount: 0, issues: [], nextSteps: [] };
    expect(await Effect.runPromise(makeFakeLinter(forced).shape.lint(htmlTarget))).toBe(forced);
  });

  it("auth store runs the device-code flow and hands out the token once", async () => {
    const auth = makeFakeAuthStore(new Map([["100.64.0.7", humanCaller.instance]]));
    const request = { name: "codex", label: "vps-1", host: "vps-1", requestedScopes: ["read", "write"] } as const;
    const program = Effect.gen(function* () {
      const store = yield* AuthStore;
      const ticket = yield* store.enroll(request);
      const pending = yield* store.pollEnrollment(ticket.enrollmentId);
      const grant = yield* store.approve(ticket.userCode, ["read"], humanCaller.instance);
      const approved = yield* store.pollEnrollment(ticket.enrollmentId);
      const claimed = yield* store.pollEnrollment(ticket.enrollmentId);
      return { ticket, pending, grant, approved, claimed };
    });
    const { ticket, pending, grant, approved, claimed } = await Effect.runPromise(Effect.provide(program, auth.layer));
    expect(ticket).toEqual({
      enrollmentId: "enr-1",
      userCode: "DESK-0001",
      approveUrl: "/approve?code=DESK-0001",
      expiresAt: FIXED_NOW,
    });
    expect(pending).toEqual({ status: "pending" });
    expect(grant).toEqual({ instance: "codex@vps-1", scopes: ["read"], approvedBy: "tri@mac", approvedAt: FIXED_NOW });
    expect(approved).toEqual({ status: "approved", token: "tok-enr-1", instance: "codex@vps-1", scopes: ["read"] });
    expect(claimed).toEqual({ status: "claimed" });

    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromiseExit(effect);
    expect(Exit.isFailure(await run(auth.shape.enroll(request)))).toBe(true);
    expect(Exit.isFailure(await run(auth.shape.pollEnrollment("enr-404")))).toBe(true);
    expect(Exit.isFailure(await run(auth.shape.approve("DESK-0001", ["read"], humanCaller.instance)))).toBe(true);
    const caller = await Effect.runPromise(auth.shape.verifyBearer("tok-enr-1"));
    expect(caller?.kind).toBe("agent");
    expect([...(caller?.scopes ?? [])]).toEqual(["read"]);
    expect(await Effect.runPromise(auth.shape.verifyBearer("forged"))).toBeNull();
    expect((await Effect.runPromise(auth.shape.whois("100.64.0.7")))?.instance).toBe("tri@mac");
    expect(await Effect.runPromise(auth.shape.whois("100.64.0.8"))).toBeNull();
    expect(await Effect.runPromise(auth.shape.listGrants())).toHaveLength(1);
    expect(await Effect.runPromise(auth.shape.revoke(iid("codex@vps-1")))).toBe(true);
    expect(await Effect.runPromise(auth.shape.revoke(iid("codex@vps-1")))).toBe(false);
    expect(await Effect.runPromise(auth.shape.verifyBearer("tok-enr-1"))).toBeNull();
  });

  it("auth store reports a revoked-before-claim enrollment as expired", async () => {
    const auth = makeFakeAuthStore();
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
    const ticket = await run(auth.shape.enroll({ name: "pi", label: "box", host: "box", requestedScopes: [] }));
    await run(auth.shape.approve(ticket.userCode, ["read"], humanCaller.instance));
    await run(auth.shape.revoke(iid("pi@box")));
    expect(await run(auth.shape.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "expired" });
  });

  it("event bus replays after since, follows live events, and skips the caller's own", async () => {
    const bus = makeFakeEventBus();
    const program = Effect.gen(function* () {
      const events = yield* EventBus;
      yield* events.publish(makeEvent(1));
      yield* events.publish(makeEvent(2, { instance: humanCaller.instance, type: "mark.created", markId: mid("m1") }));
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(events.subscribe(1, agentCaller.instance), 2)),
      );
      yield* Effect.yieldNow;
      yield* events.publish(makeEvent(3));
      yield* events.publish(makeEvent(4, { instance: humanCaller.instance, type: "palette.changed", cardId: null }));
      return yield* Fiber.join(fiber);
    });
    const seen = await Effect.runPromise(Effect.provide(program, bus.layer));
    expect(seen.map((e) => [e.seq, e.type])).toEqual([
      [2, "mark.created"],
      [4, "palette.changed"],
    ]);
    expect(bus.log.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  it("event bus keeps monotonic feedback cursors and tailnet-only webhooks", async () => {
    const bus = makeFakeEventBus();
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
    const me = agentCaller.instance;
    expect(await run(bus.shape.feedbackCursor(me))).toBe(0);
    await run(bus.shape.advanceFeedbackCursor(me, 7));
    await run(bus.shape.advanceFeedbackCursor(me, 3));
    expect(await run(bus.shape.feedbackCursor(me))).toBe(7);

    for (const url of [
      "http://100.64.0.2:9000/h",
      "http://[::1]:9/h",
      "http://localhost/h",
      "https://box.tail1.ts.net/h",
    ]) {
      expect((await run(bus.shape.registerWebhook({ url, events: ["mark.created"] }, me))).url).toBe(url);
    }
    for (const url of ["https://example.com/h", "http://10.0.0.1/h", "not a url"]) {
      expect(
        Exit.isFailure(await Effect.runPromiseExit(bus.shape.registerWebhook({ url, events: ["mark.created"] }, me))),
      ).toBe(true);
    }
    expect(bus.webhooks.get("wh-1")).toMatchObject({ instance: "codex@vps-1", secret: "whsec-wh-1" });
    expect(await run(bus.shape.deleteWebhook("wh-1", humanCaller.instance))).toBe(false);
    expect(await run(bus.shape.deleteWebhook("wh-1", me))).toBe(true);
    expect(await run(bus.shape.deleteWebhook("wh-1", me))).toBe(false);
  });
});
