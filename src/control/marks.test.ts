import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  fakePng,
  humanCaller,
  iid,
  makeCard,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeGitStore,
  makeMark,
  mid,
} from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import type { CardRecord, MarkRecord } from "../domain/board.ts";
import { MAX_MARK_TEXT } from "../domain/limits.ts";
import { ackMark, createMark, getMarkCropPng, listMarks, resolveMark, updateMark } from "./marks.ts";

interface Seed {
  readonly cards?: ReadonlyArray<CardRecord>;
  readonly marks?: ReadonlyArray<MarkRecord>;
}

const harness = (seed: Seed = {}) => {
  const git = makeFakeGitStore(seed);
  const bus = makeFakeEventBus();
  const capture = makeFakeCapture();
  const layer = Layer.mergeAll(git.layer, bus.layer, capture.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { git, bus, capture, run, fail };
};

const noScopes: Caller = { kind: "agent", instance: iid("nobody@vps-1"), scopes: new Set() };
const onCard = (cardId: string) => ({ cardId: cid(cardId), x: 0, y: 0, w: 10, h: 10 });

const newMark = {
  text: "make this calmer",
  target: { cardId: cid("a"), x: 1, y: 2, w: 3, h: 4 },
  anchor: { x: 5, y: 6 },
  strokes: [],
  shapes: [],
};

describe("control/marks listMarks", () => {
  const seed = {
    marks: [
      makeMark("m1", { seq: 3, target: onCard("a") }),
      makeMark("m2", { seq: 1, status: "resolved" }),
      makeMark("m3", { seq: 2 }),
      makeMark("m4", { seq: 5, target: onCard("b") }),
    ],
  };

  it("defaults to open marks sorted by seq with nextSeq = board seq", async () => {
    const { run } = harness(seed);
    const page = await run(listMarks({}, agentCaller));
    expect(page.items.map((m) => m.id)).toEqual(["m3", "m1", "m4"]);
    expect(page.nextSeq).toBe(5);
  });

  it("filters by status, cardId, and since", async () => {
    const { run } = harness(seed);
    const ids = async (query: Parameters<typeof listMarks>[0]) =>
      (await run(listMarks(query, agentCaller))).items.map((m) => m.id);
    expect(await ids({ status: "resolved" })).toEqual(["m2"]);
    expect(await ids({ status: "all" })).toEqual(["m2", "m3", "m1", "m4"]);
    expect(await ids({ cardId: cid("a") })).toEqual(["m1"]);
    expect(await ids({ since: 2 })).toEqual(["m1", "m4"]);
    expect(await ids({ since: 5 })).toEqual([]);
  });

  it("pages with limit and returns the last item seq when truncated", async () => {
    const { run } = harness(seed);
    const page = await run(listMarks({ status: "all", limit: 2 }, agentCaller));
    expect(page.items.map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(page.nextSeq).toBe(2);
    const exact = await run(listMarks({ limit: 3 }, agentCaller));
    expect(exact.nextSeq).toBe(5);
    expect((await run(listMarks({ status: "resolved" }, agentCaller))).nextSeq).toBe(5);
    expect((await run(listMarks({ status: "resolved", limit: 1 }, agentCaller))).nextSeq).toBe(5);
    const three = await run(listMarks({ status: "all", limit: 3 }, agentCaller));
    expect(three.items.map((m) => m.id)).toEqual(["m2", "m3", "m1"]);
    expect(three.nextSeq).toBe(4);
  });

  it("403s without read scope", async () => {
    const { fail } = harness();
    expect((await fail(listMarks({}, noScopes)))._tag).toBe("ForbiddenError");
  });
});

describe("control/marks createMark", () => {
  it("lets humans create marks with a fresh id and publishes mark.created", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    const view = await run(createMark(newMark, humanCaller));
    expect(view).toMatchObject({
      id: "m2",
      seq: 2,
      status: "open",
      author: humanCaller.instance,
      text: "make this calmer",
      target: newMark.target,
      anchor: newMark.anchor,
      replyCount: 0,
      resolvedAt: null,
    });
    expect(view.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(bus.log).toEqual([
      expect.objectContaining({ type: "mark.created", seq: 2, cardId: "a", markId: "m2", instance: "tri@mac" }),
    ]);
  });

  it("403s for agents and 400s on overlong text", async () => {
    const { fail, bus } = harness();
    const forbidden = await fail(createMark(newMark, agentCaller));
    expect(forbidden).toMatchObject({ _tag: "ForbiddenError", message: "Only humans may create marks." });
    const tooLong = await fail(createMark({ ...newMark, text: "x".repeat(MAX_MARK_TEXT + 1) }, humanCaller));
    expect(tooLong).toMatchObject({
      _tag: "BadRequestError",
      issues: [{ path: "text", message: "at most 8000 chars" }],
    });
    expect(bus.log).toEqual([]);
  });

  it("accepts text at exactly MAX_MARK_TEXT", async () => {
    const { run } = harness();
    expect((await run(createMark({ ...newMark, text: "x".repeat(MAX_MARK_TEXT) }, humanCaller))).id).toBe("m1");
  });
});

describe("control/marks ackMark", () => {
  it("records seen_by with an optional reply and leaves the mark open", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    const result = await run(
      ackMark(mid("m1"), { status: "addressed", body: "done", commitSha: "abc1234" }, agentCaller),
    );
    expect(result?.mark).toMatchObject({
      status: "open",
      seq: 2,
      replyCount: 1,
      seenBy: { "codex@vps-1": "addressed" },
    });
    expect(result?.userFeedback).toEqual([]);
    expect(bus.log).toEqual([expect.objectContaining({ type: "mark.acked", seq: 2, markId: "m1", cardId: null })]);
  });

  it("stores the reply fields and null for omitted body and commitSha", async () => {
    const { run, git } = harness({ marks: [makeMark("m1")] });
    await run(ackMark(mid("m1"), { status: "seen" }, agentCaller));
    await run(ackMark(mid("m1"), { status: "seen", commitSha: "abc1234" }, agentCaller));
    const stored = await run(git.shape.getMark(mid("m1")));
    expect(stored?.replies).toEqual([
      { instance: "codex@vps-1", status: "seen", body: null, commitSha: null, at: expect.any(String) },
      { instance: "codex@vps-1", status: "seen", body: null, commitSha: "abc1234", at: expect.any(String) },
    ]);
  });

  it("dedupes a bare repeat of the caller's latest status without a new commit", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    await run(ackMark(mid("m1"), { status: "seen" }, agentCaller));
    const repeat = await run(ackMark(mid("m1"), { status: "seen" }, agentCaller));
    expect(repeat?.mark).toMatchObject({ seq: 2, replyCount: 1 });
    const withBody = await run(ackMark(mid("m1"), { status: "seen", body: "on it" }, agentCaller));
    expect(withBody?.mark.replyCount).toBe(2);
    const working = await run(ackMark(mid("m1"), { status: "working" }, agentCaller));
    expect(working?.mark).toMatchObject({ replyCount: 3, seenBy: { "codex@vps-1": "working" } });
    const other = await run(ackMark(mid("m1"), { status: "working" }, { ...agentCaller, instance: iid("claude@mac") }));
    expect(other?.mark.replyCount).toBe(4);
    expect(bus.log.map((e) => e.type)).toEqual(["mark.acked", "mark.acked", "mark.acked", "mark.acked"]);
  });

  it("drains other undelivered marks but not the one just acked", async () => {
    const { run } = harness({ marks: [makeMark("m1", { seq: 1 }), makeMark("m2", { seq: 2 })] });
    const result = await run(ackMark(mid("m1"), { status: "seen" }, agentCaller));
    expect(result?.userFeedback.map((m) => m.id)).toEqual(["m2"]);
  });

  it("returns null for an unknown mark and 403s without write scope", async () => {
    const { run, fail } = harness();
    expect(await run(ackMark(mid("m9"), { status: "seen" }, agentCaller))).toBeNull();
    expect((await fail(ackMark(mid("m9"), { status: "seen" }, noScopes)))._tag).toBe("ForbiddenError");
  });
});

describe("control/marks createMark tone", () => {
  it("stores a sticky-note tone only when one is given", async () => {
    const { run, git } = harness();
    const toned = await run(createMark({ ...newMark, tone: "butter" }, humanCaller));
    expect(toned.tone).toBe("butter");
    expect((await run(git.shape.getMark(toned.id)))?.tone).toBe("butter");
    const plain = await run(createMark(newMark, humanCaller));
    expect("tone" in plain).toBe(false);
    expect(Object.hasOwn((await run(git.shape.getMark(plain.id))) ?? {}, "tone")).toBe(false);
  });
});

describe("control/marks noteSize", () => {
  it("stores a manual note size on create only when one is given", async () => {
    const { run, git } = harness();
    const sized = await run(createMark({ ...newMark, noteSize: { w: 340, h: 180 } }, humanCaller));
    expect(sized.noteSize).toEqual({ w: 340, h: 180 });
    expect((await run(git.shape.getMark(sized.id)))?.noteSize).toEqual({ w: 340, h: 180 });
    const plain = await run(createMark(newMark, humanCaller));
    expect("noteSize" in plain).toBe(false);
    expect(Object.hasOwn((await run(git.shape.getMark(plain.id))) ?? {}, "noteSize")).toBe(false);
  });

  it("sets, keeps when omitted, and clears with null on update", async () => {
    const { run, git } = harness({ marks: [makeMark("m1", { seq: 1, text: "old" })] });
    const sized = await run(updateMark(mid("m1"), { noteSize: { w: 300, h: 120 } }, humanCaller));
    expect(sized?.noteSize).toEqual({ w: 300, h: 120 });
    const kept = await run(updateMark(mid("m1"), { text: "new" }, humanCaller));
    expect(kept).toMatchObject({ text: "new", noteSize: { w: 300, h: 120 } });
    const cleared = await run(updateMark(mid("m1"), { noteSize: null }, humanCaller));
    expect(cleared === null || "noteSize" in cleared).toBe(false);
    const stored = await run(git.shape.getMark(mid("m1")));
    expect(stored).toMatchObject({ text: "new", seq: 4 });
    expect(Object.hasOwn(stored ?? {}, "noteSize")).toBe(false);
    const unsized = await run(updateMark(mid("m1"), { text: "again" }, humanCaller));
    expect(unsized === null || "noteSize" in unsized).toBe(false);
  });
});

describe("control/marks updateMark", () => {
  const floating = { cardId: null, x: 40, y: 50, w: 0, h: 0 };

  it("merges text, tone, anchor, and target, bumps seq, and publishes mark.updated", async () => {
    const { run, bus, git } = harness({ marks: [makeMark("m1", { seq: 1, text: "old", target: onCard("a") })] });
    const view = await run(updateMark(mid("m1"), { text: "new", tone: "rose" }, humanCaller));
    expect(view).toMatchObject({ id: "m1", seq: 2, text: "new", tone: "rose", target: onCard("a") });
    const moved = await run(updateMark(mid("m1"), { anchor: { x: 40, y: 50 }, target: floating }, humanCaller));
    expect(moved).toMatchObject({ seq: 3, text: "new", tone: "rose", anchor: { x: 40, y: 50 }, target: floating });
    expect((await run(git.shape.getMark(mid("m1"))))?.status).toBe("open");
    expect(bus.log).toEqual([
      expect.objectContaining({ type: "mark.updated", seq: 2, cardId: "a", markId: "m1", instance: "tri@mac" }),
      expect.objectContaining({ type: "mark.updated", seq: 3, cardId: null, markId: "m1" }),
    ]);
  });

  it("403s for agents, 400s on overlong text, and returns null for unknown marks", async () => {
    const { run, fail, bus } = harness({ marks: [makeMark("m1")] });
    const forbidden = await fail(updateMark(mid("m1"), { text: "x" }, agentCaller));
    expect(forbidden).toMatchObject({ _tag: "ForbiddenError", message: "Only humans may edit marks." });
    const tooLong = await fail(updateMark(mid("m1"), { text: "x".repeat(MAX_MARK_TEXT + 1) }, humanCaller));
    expect(tooLong).toMatchObject({ _tag: "BadRequestError" });
    expect(await run(updateMark(mid("m9"), { text: "x" }, humanCaller))).toBeNull();
    expect(bus.log).toEqual([]);
  });
});

describe("control/marks resolveMark", () => {
  it("lets humans resolve a mark once and publishes mark.resolved", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1, target: onCard("a") })] });
    const view = await run(resolveMark(mid("m1"), humanCaller));
    expect(view).toMatchObject({ status: "resolved", seq: 2, resolvedAt: expect.stringMatching(/T/) });
    const again = await run(resolveMark(mid("m1"), humanCaller));
    expect(again).toEqual(view);
    expect(bus.log).toEqual([expect.objectContaining({ type: "mark.resolved", seq: 2, cardId: "a", markId: "m1" })]);
  });

  it("403s for agent tokens with an ack hint and returns null for unknown marks", async () => {
    const { run, fail } = harness({ marks: [makeMark("m1")] });
    const error = await fail(resolveMark(mid("m1"), agentCaller));
    expect(error).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may resolve marks; agents ack with status='addressed'.",
    });
    expect(await run(resolveMark(mid("m9"), humanCaller))).toBeNull();
  });
});

describe("control/marks getMarkCropPng", () => {
  it("renders over the target card, or the floor when the mark or card is unattached", async () => {
    const { run, fail, capture } = harness({
      cards: [makeCard("a")],
      marks: [makeMark("m1", { target: onCard("a") }), makeMark("m2"), makeMark("m3", { target: onCard("gone") })],
    });
    expect(await run(getMarkCropPng(mid("m1")))).toEqual(fakePng("mark:m1:a:night"));
    expect(await run(getMarkCropPng(mid("m2")))).toEqual(fakePng("mark:m2:floor:night"));
    expect(await run(getMarkCropPng(mid("m3")))).toEqual(fakePng("mark:m3:floor:night"));
    expect(await run(getMarkCropPng(mid("m9")))).toBeNull();
    capture.status = "offline";
    expect((await fail(getMarkCropPng(mid("m1"))))._tag).toBe("UnavailableError");
  });
});
