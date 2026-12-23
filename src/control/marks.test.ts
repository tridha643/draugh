import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";
import {
  agentCaller,
  cid,
  fakePng,
  humanCaller,
  iid,
  makeCard,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeEvent,
  makeMark,
  mid,
  DEFAULT_FRAME,
} from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import type { AgentPrimitive, CanvasFrame, CanvasShape } from "../domain/canvas-shapes.ts";
import type { CardRecord } from "../domain/board.ts";
import type { Edge } from "../domain/card-edges.ts";
import type { MarkRecord } from "../domain/mark-record.ts";
import { encodeIndexCursor } from "../domain/projection.ts";
import { MAX_MARK_TEXT } from "../domain/limits.ts";
import { EventBus } from "../ports/events.ts";
import { ackMark, getMarkCropPng, resolveMark, updateMark } from "./marks.ts";
import { createMark } from "./create-mark.ts";
import { listMarks } from "./mark-pages.ts";
import { submitFeedback, waitForFeedback } from "./submit-feedback.ts";

interface Seed {
  readonly cards?: ReadonlyArray<CardRecord>;
  readonly marks?: ReadonlyArray<MarkRecord>;
  readonly edges?: ReadonlyArray<Edge>;
  readonly canvasShapes?: ReadonlyArray<CanvasShape>;
  readonly canvasFrames?: ReadonlyArray<CanvasFrame>;
  readonly agentPrimitives?: ReadonlyArray<AgentPrimitive>;
}

const harness = (seed: Seed = {}) => {
  const git = makeFakeBoardStore(seed);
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

  it("filters by author kind, treating marks without one as human", async () => {
    const { run } = harness({
      marks: [
        makeMark("m1", { seq: 1 }),
        makeMark("m2", { seq: 2, authorKind: "agent" }),
        makeMark("m3", { seq: 3, authorKind: "human" }),
      ],
    });
    const ids = async (authorKind?: "human" | "agent") =>
      (await run(listMarks(authorKind === undefined ? {} : { authorKind }, agentCaller))).items.map((m) => m.id);
    expect(await ids("human")).toEqual(["m1", "m3"]);
    expect(await ids("agent")).toEqual(["m2"]);
    expect(await ids()).toEqual(["m1", "m2", "m3"]);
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

  it("keeps the watermark behind a split sequence and applies filters before paging", async () => {
    const { run } = harness({
      marks: [
        makeMark("m9", { seq: 1 }),
        makeMark("m2", { seq: 2 }),
        makeMark("m3", { seq: 2, authorKind: "agent" }),
        makeMark("m4", { seq: 2 }),
        makeMark("m5", { seq: 6 }),
      ],
    });
    const query = { since: 1, limit: 1, authorKind: "human" } as const;
    const first = await run(listMarks({ ...query, cursor: "" }, agentCaller));
    expect(await run(listMarks({ cursor: encodeIndexCursor(1), limit: 1 }, agentCaller))).toEqual(first);
    expect(first).toMatchObject({ items: [{ id: "m2" }], nextSeq: 1 });
    const second = await run(listMarks({ ...query, cursor: first.nextCursor! }, agentCaller));
    expect(second).toMatchObject({ items: [{ id: "m4" }], nextSeq: 5 });
    expect(await run(listMarks({ ...query, cursor: second.nextCursor! }, agentCaller))).toMatchObject({
      items: [{ id: "m5" }],
      nextSeq: 6,
      nextCursor: null,
    });
    expect(await run(listMarks(query, agentCaller))).toMatchObject({ items: [{ id: "m2" }, { id: "m4" }], nextSeq: 5 });
  });

  it("403s without read scope", async () => {
    const { fail } = harness();
    expect((await fail(listMarks({}, noScopes)))._tag).toBe("ForbiddenError");
  });
});

describe("control/marks createMark", () => {
  it("lets humans create marks with a fresh id and publishes mark.created", async () => {
    const { run, bus } = harness({ cards: [makeCard("a")], marks: [makeMark("m1", { seq: 1 })] });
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

  it("403s without write scope and 400s on overlong text", async () => {
    const { fail, bus } = harness();
    const forbidden = await fail(createMark(newMark, noScopes));
    expect(forbidden).toMatchObject({ _tag: "ForbiddenError" });
    const tooLong = await fail(createMark({ ...newMark, text: "x".repeat(MAX_MARK_TEXT + 1) }, humanCaller));
    expect(tooLong).toMatchObject({
      _tag: "BadRequestError",
      issues: [{ path: "text", message: "at most 8000 chars" }],
    });
    expect(bus.log).toEqual([]);
  });

  it("accepts text at exactly MAX_MARK_TEXT", async () => {
    const { run } = harness({ cards: [makeCard("a")] });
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

  it("never drains agent notes, from this agent or any other", async () => {
    const other = iid("claude@mac");
    const { run } = harness({
      marks: [
        makeMark("m1", { seq: 1 }),
        makeMark("m2", { seq: 2, authorKind: "agent", author: other }),
        makeMark("m3", { seq: 3, authorKind: "human" }),
      ],
    });
    const result = await run(ackMark(mid("m1"), { status: "seen" }, agentCaller));
    expect(result?.userFeedback.map((m) => m.id)).toEqual(["m3"]);
  });

  it("returns null for an unknown mark and 403s without write scope", async () => {
    const { run, fail } = harness();
    expect(await run(ackMark(mid("m9"), { status: "seen" }, agentCaller))).toBeNull();
    expect((await fail(ackMark(mid("m9"), { status: "seen" }, noScopes)))._tag).toBe("ForbiddenError");
  });
});

describe("control/marks createMark tone", () => {
  it("stores a sticky-note tone only when one is given", async () => {
    const { run, git } = harness({ cards: [makeCard("a")] });
    const toned = await run(createMark({ ...newMark, tone: "butter" }, humanCaller));
    expect(toned.tone).toBe("butter");
    expect((await run(git.shape.getMark(toned.id)))?.tone).toBe("butter");
    const plain = await run(createMark(newMark, humanCaller));
    expect("tone" in plain).toBe(false);
    expect(Object.hasOwn((await run(git.shape.getMark(plain.id))) ?? {}, "tone")).toBe(false);
  });
});

describe("control/marks createMark lineRange", () => {
  it("stores a forward line range only when one is given and rejects a reversed one", async () => {
    const { run, fail, git } = harness({ cards: [makeCard("a")] });
    const ranged = await run(createMark({ ...newMark, lineRange: { start: 12, end: 24 } }, humanCaller));
    expect(ranged.lineRange).toEqual({ start: 12, end: 24 });
    expect((await run(git.shape.getMark(ranged.id)))?.lineRange).toEqual({ start: 12, end: 24 });
    const single = await run(createMark({ ...newMark, lineRange: { start: 7, end: 7 } }, humanCaller));
    expect(single.lineRange).toEqual({ start: 7, end: 7 });
    const plain = await run(createMark(newMark, humanCaller));
    expect(Object.hasOwn((await run(git.shape.getMark(plain.id))) ?? {}, "lineRange")).toBe(false);
    const reversed = await fail(createMark({ ...newMark, lineRange: { start: 24, end: 12 } }, humanCaller));
    expect(reversed).toMatchObject({
      _tag: "BadRequestError",
      message: "lineRange ends at line 12, before it starts at line 24.",
      issues: [{ path: "lineRange.end", message: "must be at least 24" }],
    });
  });
});

describe("control/marks noteSize", () => {
  it("stores a manual note size on create only when one is given", async () => {
    const { run, git } = harness({ cards: [makeCard("a")] });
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

  it("403s for agents on human marks, 400s on overlong text, and returns null for unknown marks", async () => {
    const { run, fail, bus } = harness({ marks: [makeMark("m1")] });
    const forbidden = await fail(updateMark(mid("m1"), { text: "x" }, agentCaller));
    expect(forbidden).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may edit mark m1; agents may edit only their own notes.",
    });
    expect((await fail(updateMark(mid("m1"), { text: "x" }, noScopes)))._tag).toBe("ForbiddenError");
    const tooLong = await fail(updateMark(mid("m1"), { text: "x".repeat(MAX_MARK_TEXT + 1) }, humanCaller));
    expect(tooLong).toMatchObject({ _tag: "BadRequestError" });
    expect(await run(updateMark(mid("m9"), { text: "x" }, humanCaller))).toBeNull();
    expect(bus.log).toEqual([]);
  });
});

describe("control/marks cardRev", () => {
  const element = { selector: "h1", tag: "h1", textSnippet: "Hi", outerHtmlSnippet: "<h1>Hi</h1>" };
  const cards = [makeCard("a", { rev: 4 }), makeCard("b", { rev: 9 })];

  it("saves the card version a mark was drawn on, preferring the one its element was picked at", async () => {
    const { run } = harness({ cards });
    const revOf = async (target: MarkRecord["target"]) =>
      (await run(createMark({ ...newMark, target }, humanCaller))).cardRev;
    expect(await revOf(onCard("a"))).toBe(4);
    expect(await revOf({ ...onCard("a"), element })).toBe(4);
    expect(await revOf({ ...onCard("a"), element: { ...element, view: { rev: 2, props: {} } } })).toBe(2);
    const picked = { ...element, view: { rev: 2, props: {} } };
    expect(await revOf({ ...onCard("a"), cardId: null, element: picked })).toBeUndefined();
  });

  it("keeps the version through note edits and moves, and restamps only a new pin", async () => {
    const { run } = harness({ cards, marks: [makeMark("m1", { seq: 1, target: onCard("a"), cardRev: 3 })] });
    const revAfter = async (edit: Parameters<typeof updateMark>[1]) =>
      (await run(updateMark(mid("m1"), edit, humanCaller)))?.cardRev;
    expect(await revAfter({ text: "new" })).toBe(3);
    expect(await revAfter({ text: "moved", target: { ...onCard("a"), x: 90 } })).toBe(3);
    expect(await revAfter({ target: { ...onCard("a"), element } })).toBe(4);
    expect(await revAfter({ target: { ...onCard("a"), element: { ...element, view: { rev: 2, props: {} } } } })).toBe(
      2,
    );
    expect(await revAfter({ target: onCard("b") })).toBe(9);
    expect(await revAfter({ target: { ...onCard("b"), cardId: null } })).toBeUndefined();
  });

  it("sends the drawn version with the review", async () => {
    const { run, bus } = harness({ cards, marks: [makeMark("m1", { seq: 1, target: onCard("a"), cardRev: 3 })] });
    await run(submitFeedback({}, humanCaller));
    expect(bus.log.at(-1)?.marks).toMatchObject([{ id: "m1", cardRev: 3 }]);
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

  it("403s for agent tokens on human marks and returns null for unknown marks", async () => {
    const { run, fail, bus } = harness({ marks: [makeMark("m1")] });
    const error = await fail(resolveMark(mid("m1"), agentCaller));
    expect(error).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may resolve mark m1; agents may resolve only their own notes.",
    });
    expect((await fail(resolveMark(mid("m1"), noScopes)))._tag).toBe("ForbiddenError");
    expect(await run(resolveMark(mid("m9"), humanCaller))).toBeNull();
    expect(bus.log).toEqual([]);
  });
});

describe("control/marks agent notes", () => {
  const otherAgent: Caller = { ...agentCaller, instance: iid("claude@mac") };
  const cardA = makeCard("a");
  const note = (overrides: Partial<Parameters<typeof createMark>[0]> = {}) => ({
    text: "the legend overlaps the axis",
    target: { ref: { kind: "card", id: "a" } } as const,
    ...overrides,
  });

  it("pins a cobalt note to an object by ref and places it beside the target", async () => {
    const { run, git, bus } = harness({ cards: [cardA] });
    const reads = vi.spyOn(git.shape, "snapshot");
    const view = await run(createMark(note(), agentCaller));
    expect(reads).toHaveBeenCalledTimes(1);
    expect(view).toMatchObject({
      id: "m1",
      author: "codex@vps-1",
      authorKind: "agent",
      strokeCount: 0,
      shapeCount: 0,
      target: { cardId: "a", x: 0, y: 0, w: 640, h: 480, ref: { kind: "card", id: "a" } },
      anchor: { x: 704, y: 204 },
    });
    const stored = await run(git.shape.getMark(mid("m1")));
    expect(stored).toMatchObject({ authorKind: "agent", strokes: [], shapes: [] });
    expect(Object.hasOwn(stored?.target ?? {}, "element")).toBe(false);
    expect(bus.log).toEqual([
      expect.objectContaining({ type: "mark.created", markId: "m1", cardId: "a", authorKind: "agent" }),
    ]);
  });

  it("stores human marks as human and keeps a picked element on a ref pin", async () => {
    const { run, git } = harness({
      cards: [cardA],
      canvasShapes: [{ id: "s1", kind: "rect", seed: 1, x1: 0, y1: 600, x2: 10, y2: 610 }],
    });
    await run(createMark(newMark, humanCaller));
    expect((await run(git.shape.getMark(mid("m1"))))?.authorKind).toBe("human");
    const element = { selector: "#legend", tag: "", textSnippet: "Legend", outerHtmlSnippet: "" };
    const view = await run(createMark(note({ target: { ref: { kind: "card", id: "a" }, element } }), agentCaller));
    expect(view.target.element).toEqual(element);
    const onShape = await run(createMark(note({ target: { ref: { kind: "shape", id: "s1" } } }), agentCaller));
    expect(onShape.target).toEqual({ cardId: null, x: 0, y: 600, w: 10, h: 10, ref: { kind: "shape", id: "s1" } });
  });

  it("steps around cards, closed shapes, and open notes, but not lines or resolved notes", async () => {
    const blocker = makeCard("b", { frame: { ...DEFAULT_FRAME, x: 700, y: 200, w: 100, h: 100 } });
    const arrow = { id: "l1", kind: "arrow", seed: 1, x1: 700, y1: 700, x2: 900, y2: 900 } as const;
    const { run } = harness({
      cards: [cardA, blocker],
      canvasShapes: [arrow],
      marks: [makeMark("m1", { status: "resolved", anchor: { x: 216, y: 544 } })],
    });
    expect((await run(createMark(note(), agentCaller))).anchor).toEqual({ x: 216, y: 544 });
    const sized = await run(createMark(note({ noteSize: { w: 300, h: 100 } }), agentCaller));
    expect(sized.anchor).toEqual({ x: -364, y: 190 });
  });

  it("uses an explicit anchor, or the floor when there is no target", async () => {
    const { run, fail } = harness({ cards: [cardA] });
    expect((await run(createMark(note({ anchor: { x: 5, y: 6 } }), agentCaller))).anchor).toEqual({ x: 5, y: 6 });
    const floor = await run(createMark({ text: "parking lot", anchor: { x: 900, y: 40 } }, agentCaller));
    expect(floor.target).toEqual({ cardId: null, x: 900, y: 40, w: 0, h: 0 });
    expect(floor.anchor).toEqual({ x: 900, y: 40 });
    expect(await fail(createMark({ text: "nowhere" }, agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "pass target (a {ref} pin or a full box) or anchor (a floor position)",
      issues: [{ path: "target", message: "target or anchor is required" }],
    });
    expect(await fail(createMark(note({ target: { ref: { kind: "card", id: "zz" } } }), agentCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "card zz not found on the board.",
    });
  });

  it("refuses agent ink so crimson stays the human's pen", async () => {
    const { fail, bus } = harness({ cards: [cardA] });
    const stroke = { id: "s1", points: [{ x: 1, y: 1, pressure: 0.5 }], size: 4 };
    const shape = { id: "r1", shape: "rect", x: 0, y: 0, w: 1, h: 1, seed: 1, hachure: false } as const;
    for (const ink of [{ strokes: [stroke] }, { shapes: [shape] }]) {
      expect(await fail(createMark(note(ink), agentCaller))).toMatchObject({
        _tag: "ForbiddenError",
        message: "Only humans draw mark strokes and shapes; agents post notes and draw with mutate_canvas.",
      });
    }
    expect(bus.log).toEqual([]);
  });

  it("lets an agent edit and resolve only its own notes, and humans any note", async () => {
    const { run, fail } = harness({
      marks: [
        makeMark("m1", { authorKind: "agent", author: agentCaller.instance }),
        makeMark("m2", { authorKind: "agent", author: otherAgent.instance }),
        makeMark("m3", { author: agentCaller.instance }),
        makeMark("m4", { authorKind: "agent", author: otherAgent.instance }),
      ],
    });
    expect((await run(updateMark(mid("m1"), { text: "revised" }, agentCaller)))?.text).toBe("revised");
    expect((await run(resolveMark(mid("m1"), agentCaller)))?.status).toBe("resolved");
    for (const id of ["m2", "m3"]) {
      expect((await fail(updateMark(mid(id), { text: "x" }, agentCaller)))._tag).toBe("ForbiddenError");
      expect((await fail(resolveMark(mid(id), agentCaller)))._tag).toBe("ForbiddenError");
    }
    expect((await run(updateMark(mid("m2"), { text: "human edit" }, humanCaller)))?.text).toBe("human edit");
    expect((await run(resolveMark(mid("m4"), humanCaller)))?.status).toBe("resolved");
    expect(await run(updateMark(mid("m9"), { text: "x" }, agentCaller))).toBeNull();
    expect(await run(resolveMark(mid("m9"), agentCaller))).toBeNull();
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

describe("control/marks target refs", () => {
  const primitive: AgentPrimitive = {
    id: "p1",
    kind: "arrow",
    x: 0,
    y: 0,
    w: -40,
    h: 20,
    color: "#2f3cff",
    author: agentCaller.instance,
  };
  const scene: Seed = {
    cards: [makeCard("a"), makeCard("b")],
    edges: [{ from: cid("a"), to: cid("b") }],
    canvasShapes: [{ id: "s1", kind: "rect", seed: 1, x1: 0, y1: 0, x2: 10, y2: 10 }],
    canvasFrames: [{ id: "f1", name: "Group", x: 0, y: 0, w: 100, h: 100 }],
    agentPrimitives: [primitive],
  };
  const box = { x: 1, y: 2, w: 3, h: 4 };
  const pinnedTo = (kind: "shape" | "frame" | "edge" | "primitive", id: string) => ({
    ...newMark,
    target: { cardId: null, ...box, ref: { kind, id } },
  });

  it("pins a note to every object kind and returns the exact ref from list_marks", async () => {
    const { run } = harness(scene);
    const refs = [
      { kind: "shape", id: "s1" },
      { kind: "frame", id: "f1" },
      { kind: "edge", id: "a->b" },
      { kind: "primitive", id: "p1" },
    ] as const;
    for (const ref of refs) await run(createMark(pinnedTo(ref.kind, ref.id), humanCaller));
    const onCard = { ...newMark, target: { ...newMark.target, ref: { kind: "card", id: "a" } as const } };
    const created = await run(createMark(onCard, humanCaller));
    expect(created.target).toEqual(onCard.target);
    const page = await run(listMarks({}, agentCaller));
    expect(page.items.map((m) => m.target.ref)).toEqual([...refs, { kind: "card", id: "a" }]);
    expect((await run(listMarks({ cardId: cid("a") }, agentCaller))).items.map((m) => m.id)).toEqual(["m5"]);
  });

  it("rejects missing cards with or without an explicit ref, without changing existing marks", async () => {
    const legacy = makeMark("m1", { target: onCard("gone") });
    const { run, fail, git, bus } = harness({ marks: [legacy] });
    const ref = { kind: "card", id: "gone" } as const;
    const missing = { _tag: "NotFoundError", message: "card gone not found on the board." };
    for (const target of [legacy.target, { ...legacy.target, ref }]) {
      expect(await fail(createMark({ ...newMark, target }, humanCaller))).toMatchObject(missing);
      expect(await fail(updateMark(legacy.id, { target, text: "lost" }, humanCaller))).toMatchObject(missing);
    }
    expect(await run(git.shape.readMarks())).toEqual([legacy]);
    expect(bus.log).toEqual([]);
    expect(await run(updateMark(legacy.id, { text: "kept" }, humanCaller))).toMatchObject({
      text: "kept",
      target: legacy.target,
    });
    const floor = { ...newMark.target, cardId: null };
    expect(await run(createMark({ ...newMark, target: floor }, humanCaller))).toMatchObject({
      id: "m2",
      target: floor,
    });
  });

  it("replays a removed pin only for the same author and key", async () => {
    const prior = makeMark("m1", { idempotencyKey: "original", text: "edited" });
    const { run, fail, bus } = harness({ marks: [prior] });
    const request = {
      text: "first",
      idempotencyKey: "original",
      target: { ref: { kind: "card", id: "gone" } },
    } as const;
    expect(await run(createMark(request, humanCaller))).toMatchObject({
      id: prior.id,
      text: prior.text,
      target: prior.target,
    });
    expect(await fail(createMark(request, agentCaller))).toMatchObject({ _tag: "NotFoundError" });
    expect(await fail(createMark({ ...request, idempotencyKey: "other" }, humanCaller))).toMatchObject({
      _tag: "NotFoundError",
    });
    expect(bus.log).toEqual([]);
  });

  it("rejects a ref to a missing object with 404 before allocating a mark id", async () => {
    const { run, fail, git } = harness(scene);
    expect(await fail(createMark(pinnedTo("shape", "ghost"), humanCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "shape ghost not found on the board.",
    });
    expect(await fail(createMark(pinnedTo("edge", "b->a"), humanCaller))).toMatchObject({ _tag: "NotFoundError" });
    expect(await run(git.shape.nextMarkId())).toBe("m1");
  });

  it("rejects a cardId that disagrees with the ref with 400", async () => {
    const { fail } = harness(scene);
    const mismatched = { ...newMark, target: { ...newMark.target, ref: { kind: "card", id: "b" } as const } };
    expect(await fail(createMark(mismatched, humanCaller))).toEqual(
      expect.objectContaining({
        _tag: "BadRequestError",
        message: 'target.cardId must be "b" for a card ref.',
        issues: [{ path: "target.cardId", message: 'expected "b"' }],
      }),
    );
    const shapeWithCard = { ...newMark, target: { ...newMark.target, ref: { kind: "shape", id: "s1" } as const } };
    expect(await fail(createMark(shapeWithCard, humanCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "target.cardId must be null for a shape ref.",
    });
  });

  it("validates a re-anchoring PATCH and leaves edits without a target alone", async () => {
    const { run, fail } = harness({ ...scene, marks: [makeMark("m1")] });
    const moved = await run(updateMark(mid("m1"), { target: pinnedTo("frame", "f1").target }, humanCaller));
    expect(moved?.target.ref).toEqual({ kind: "frame", id: "f1" });
    expect(await fail(updateMark(mid("m1"), { target: pinnedTo("frame", "f9").target }, humanCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "frame f9 not found on the board.",
    });
    expect((await run(updateMark(mid("m1"), { text: "still here" }, humanCaller)))?.target.ref).toEqual({
      kind: "frame",
      id: "f1",
    });
  });
});

describe("control/marks waitForFeedback", () => {
  it("returns undelivered marks at once, delivering each once, and needs the read scope", async () => {
    const { run, fail } = harness({
      marks: [makeMark("m1", { seq: 4 }), makeMark("m2", { seq: 5, status: "resolved" })],
    });
    const first = await run(waitForFeedback(0, agentCaller));
    expect(first.items.map((mark) => mark.id)).toEqual(["m1"]);
    expect(first.nextSeq).toBe(5);
    expect(await run(waitForFeedback(0, agentCaller))).toEqual({ items: [], nextSeq: 5 });
    expect(await fail(waitForFeedback(0, noScopes))).toMatchObject({ _tag: "ForbiddenError" });
  });

  it("delivers a mark once when other agents reply to it, and again when a human edits it", async () => {
    const { run } = harness({ marks: [makeMark("m1", { seq: 1 }), makeMark("m2", { seq: 2 })] });
    const other: Caller = { ...agentCaller, instance: iid("claude@mac") };
    const delivered = async () => (await run(waitForFeedback(0, agentCaller))).items.map((mark) => mark.id);

    await run(ackMark(mid("m1"), { status: "seen" }, other));
    expect(await delivered()).toEqual(["m1", "m2"]);
    await run(ackMark(mid("m1"), { status: "addressed" }, other));
    expect(await delivered()).toEqual([]);
    await run(updateMark(mid("m1"), { text: "looser" }, humanCaller));
    expect(await delivered()).toEqual(["m1"]);
  });

  it("keeps waiting through events that bring no feedback, then returns the human's new mark", async () => {
    const { run, bus } = harness({
      cards: [makeCard("a")],
      marks: [makeMark("m1", { seq: 4, author: agentCaller.instance })],
    });
    const waiting = run(waitForFeedback(5, agentCaller));
    await Effect.runPromise(bus.shape.publish(makeEvent(90, { instance: humanCaller.instance })));
    const created = await run(createMark(newMark, humanCaller));
    const page = await waiting;
    expect(page.items.map((mark) => mark.id)).toEqual([created.id]);
    expect(page.nextSeq).toBe(created.seq);
  });

  it("keeps a mark whose cursor is still being saved when the wait times out", async () => {
    const git = makeFakeBoardStore({ cards: [makeCard("a")], marks: [] });
    const bus = makeFakeEventBus();
    const page = await Effect.runPromise(
      Effect.gen(function* () {
        const listening = yield* Deferred.make<void>();
        const saving = yield* Deferred.make<void>();
        const saved = yield* Deferred.make<void>();
        const slowSave = Layer.succeed(EventBus, {
          ...bus.shape,
          subscribe: (since, exclude) =>
            Stream.unwrap(Effect.as(Deferred.succeed(listening, undefined), bus.shape.subscribe(since, exclude))),
          advanceFeedbackCursor: (instance, seq) =>
            Effect.gen(function* () {
              const previous = yield* bus.shape.advanceFeedbackCursor(instance, seq);
              yield* Deferred.succeed(saving, undefined);
              yield* Deferred.await(saved);
              return previous;
            }),
        });
        const waiting = yield* Effect.forkChild(Effect.provide(waitForFeedback(5, agentCaller), slowSave));
        yield* Deferred.await(listening);
        yield* createMark(newMark, humanCaller);
        yield* Deferred.await(saving);
        yield* TestClock.adjust("5 seconds");
        yield* Deferred.succeed(saved, undefined);
        return yield* Fiber.join(waiting);
      }).pipe(Effect.provide(Layer.mergeAll(git.layer, bus.layer, makeFakeCapture().layer, TestClock.layer()))),
    );
    expect(page.items.map((mark) => mark.id)).toEqual(["m1"]);
  });

  it("keeps waiting when open marks are at or below the shared cursor", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 }), makeMark("m2", { seq: 2 })] });
    await run(bus.shape.advanceFeedbackCursor(agentCaller.instance, 2));
    const subscribe = vi.spyOn(bus.shape, "subscribe");
    expect(await run(waitForFeedback(0, agentCaller))).toEqual({ items: [], nextSeq: 2 });
    expect(subscribe).toHaveBeenCalledWith(2, null);
  });

  it("times out with no items and makes no claim when all marks are resolved", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 4, status: "resolved" })] });
    const claim = vi.spyOn(bus.shape, "advanceFeedbackCursor");
    expect(await run(waitForFeedback(0.05, agentCaller))).toEqual({ items: [], nextSeq: 4 });
    expect(claim).not.toHaveBeenCalled();
  });
});

describe("control/marks submitFeedback", () => {
  it("replays a review after resolution without notifying local listeners again", async () => {
    const { run, fail, bus } = harness({ marks: [makeMark("m1")] });
    const id = mid("m1");
    const req = { idempotencyKey: "retry", markIds: [id] };
    const first = await run(submitFeedback(req, humanCaller));
    await run(resolveMark(id, humanCaller));
    expect(await run(submitFeedback(req, humanCaller))).toEqual(first);
    expect(await fail(submitFeedback({ ...req, message: "changed" }, humanCaller))).toMatchObject({
      _tag: "ConflictError",
    });
    expect(bus.log.map((event) => event.type)).toEqual(["review.submitted", "mark.resolved"]);
  });

  it("batches only unsubmitted open human marks in seq order and stamps submittedAt", async () => {
    const { run, bus, git } = harness({
      marks: [
        makeMark("m2", { seq: 5, target: { cardId: cid("a"), x: 0, y: 0, w: 1, h: 1 } }),
        makeMark("m1", { seq: 2, target: { cardId: cid("a"), x: 0, y: 0, w: 1, h: 1 } }),
        makeMark("m3", { seq: 3, submittedAt: "2026-01-01T00:00:00.000Z" }),
        makeMark("m4", { seq: 4, status: "resolved" }),
        makeMark("m5", { seq: 6, author: agentCaller.instance, authorKind: "agent" }),
      ],
    });
    const out = await run(submitFeedback({ message: "  review batch  " }, humanCaller));
    expect(out).toMatchObject({ count: 2, markIds: ["m1", "m2"] });
    expect(bus.log).toEqual([
      expect.objectContaining({
        seq: out.seq,
        type: "review.submitted",
        cardId: "a",
        markId: "m1",
        markIds: ["m1", "m2"],
        message: "review batch",
        authorKind: "human",
      }),
    ]);
    expect((await run(git.shape.getMark(mid("m1"))))?.submittedAt).toBe(out.submittedAt);
    expect((await run(git.shape.getMark(mid("m2"))))?.submittedAt).toBe(out.submittedAt);

    const repeat = await run(submitFeedback({ message: "   " }, humanCaller));
    expect(repeat).toMatchObject({ seq: out.seq, markIds: [], count: 0 });
    expect(bus.log).toHaveLength(1);
  });

  it("supports explicit markIds (deduped), cross-card null cardId, and message-only submits", async () => {
    const { run, bus } = harness({
      marks: [
        makeMark("m1", {
          seq: 1,
          submittedAt: "2026-01-01T00:00:00.000Z",
          target: { cardId: cid("a"), x: 0, y: 0, w: 1, h: 1 },
        }),
        makeMark("m2", { seq: 2, target: { cardId: cid("b"), x: 0, y: 0, w: 1, h: 1 } }),
      ],
    });
    const out = await run(submitFeedback({ markIds: [mid("m1"), mid("m2"), mid("m1")] }, humanCaller));
    expect(out).toMatchObject({ count: 2, markIds: ["m1", "m2"] });
    expect(bus.log[0]).toMatchObject({ type: "review.submitted", cardId: null, markId: "m1", markIds: ["m1", "m2"] });
    expect("message" in (bus.log[0] ?? {})).toBe(false);

    const msgOnly = await run(submitFeedback({ message: "looks good" }, humanCaller));
    expect(msgOnly).toMatchObject({ count: 0, markIds: [] });
    expect(bus.log[1]).toMatchObject({
      type: "review.submitted",
      cardId: null,
      markId: null,
      markIds: [],
      message: "looks good",
    });
  });

  it("rejects agents, missing marks, resolved marks, and agent notes", async () => {
    const { fail, bus } = harness({
      marks: [
        makeMark("m1", { status: "resolved" }),
        makeMark("m2", { author: agentCaller.instance, authorKind: "agent" }),
      ],
    });
    expect(await fail(submitFeedback({}, agentCaller))).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may submit feedback.",
    });
    expect(await fail(submitFeedback({ markIds: [mid("m9")] }, humanCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "Mark m9 not found.",
    });
    expect(await fail(submitFeedback({ markIds: [mid("m1")] }, humanCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "Mark m1 cannot be submitted; only open human marks can be sent to an agent.",
      issues: [{ path: "markIds", message: "mark m1 is not an open human mark" }],
    });
    expect(await fail(submitFeedback({ markIds: [mid("m2")] }, humanCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "Mark m2 cannot be submitted; only open human marks can be sent to an agent.",
    });
    expect(bus.log).toEqual([]);
  });

  it("memoizes default listMarks pages per BoardState and bounds the per-board query cache to 32 keys", async () => {
    const { run } = harness({
      marks: [
        makeMark("m1", { seq: 1, status: "open", authorKind: "human" }),
        makeMark("m2", { seq: 2, status: "resolved", authorKind: "agent" }),
      ],
    });
    const openA = await run(listMarks({}, agentCaller));
    const openB = await run(listMarks({ status: "open" }, agentCaller));
    const resolved = await run(listMarks({ status: "resolved" }, agentCaller));
    const byAuthor = await run(listMarks({ authorKind: "agent", status: "all" }, agentCaller));
    const byCard = await run(listMarks({ cardId: cid("hero") }, agentCaller));
    expect("nextCursor" in openA).toBe(false);
    expect(openB).toBe(openA);
    expect(resolved).not.toBe(openA);
    expect(byAuthor).not.toBe(resolved);
    expect(byCard).not.toBe(openA);
    const filled = await Promise.all(
      Array.from({ length: 28 }, (_, i) => run(listMarks({ since: i + 1 }, agentCaller))),
    );
    expect(await run(listMarks({ since: 28 }, agentCaller))).toBe(filled[27]);
    const extraA = await run(listMarks({ since: 99 }, agentCaller));
    const extraB = await run(listMarks({ since: 99 }, agentCaller));
    expect(extraB).not.toBe(extraA);
  });
});
