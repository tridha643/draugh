import { describe, expect, it } from "vitest";
import { cid, makeMark, mid } from "../../test/fakes.ts";
import type { MarkRecord, MarkTargetRef } from "./mark-record.ts";
import { detachRemovedTargets, edgeTargetId, markTargetRef, sceneHasTarget, type TargetScene } from "./mark-targets.ts";

const scene: TargetScene = {
  cards: [{ id: "hero" }, { id: "notes" }],
  edges: [{ from: "hero", to: "notes" }],
  canvasShapes: [{ id: "s1" }],
  canvasFrames: [{ id: "f1" }],
  agentPrimitives: [{ id: "p1" }],
};
const bare: TargetScene = { cards: [], edges: [] };

const box = { x: 10, y: 20, w: 100, h: 40 };
const pinned = (id: string, ref: MarkTargetRef) =>
  makeMark(id, {
    seq: 3,
    target: { cardId: ref.kind === "card" ? cid(ref.id) : null, ...box, ref },
    anchor: { x: 130, y: 25 },
  });

describe("domain/mark-targets", () => {
  it("names an edge target by its endpoints", () => {
    expect(edgeTargetId({ from: "a", to: "b" })).toBe("a->b");
  });

  it("reads a mark's target from its ref, else its card, else none", () => {
    expect(markTargetRef({ cardId: null, ...box, ref: { kind: "shape", id: "s1" } })).toEqual({
      kind: "shape",
      id: "s1",
    });
    expect(markTargetRef({ cardId: cid("hero"), ...box })).toEqual({ kind: "card", id: "hero" });
    expect(markTargetRef({ cardId: null, ...box })).toBeNull();
  });

  it("finds every object kind on the board and nothing on a board without canvas objects", () => {
    const refs: ReadonlyArray<MarkTargetRef> = [
      { kind: "card", id: "hero" },
      { kind: "shape", id: "s1" },
      { kind: "frame", id: "f1" },
      { kind: "edge", id: "hero->notes" },
      { kind: "primitive", id: "p1" },
    ];
    expect(refs.map((ref) => sceneHasTarget(scene, ref))).toEqual([true, true, true, true, true]);
    expect(refs.map((ref) => sceneHasTarget(bare, ref))).toEqual([false, false, false, false, false]);
    expect(sceneHasTarget(scene, { kind: "shape", id: "f1" })).toBe(false);
    expect(sceneHasTarget(scene, { kind: "edge", id: "notes->hero" })).toBe(false);
  });

  it("skips unchanged collections and keeps pins on retained ids across replacements", () => {
    const canvasShapes = [
      {
        get id(): string {
          throw new Error("unchanged shapes should not be scanned");
        },
      },
    ];
    const before = { ...scene, canvasShapes };
    const after = { ...before, cards: [{ id: "notes" }, { id: "new" }] };
    const marks = [pinned("m1", { kind: "card", id: "notes" }), pinned("m2", { kind: "card", id: "hero" })];
    expect(detachRemovedTargets(before, after, marks).map((m) => m.id)).toEqual(["m2"]);
    expect(sceneHasTarget(before, { kind: "card", id: "hero" })).toBe(true);
  });

  it("frees marks whose object was removed at their world anchor and leaves every other mark alone", () => {
    const marks = [
      { ...pinned("m1", { kind: "shape", id: "s1" }), feedbackSeq: 2 },
      pinned("m2", { kind: "frame", id: "f1" }),
      pinned("m3", { kind: "edge", id: "hero->notes" }),
      pinned("m4", { kind: "primitive", id: "p1" }),
      pinned("m5", { kind: "card", id: "notes" }),
      makeMark("m6", { target: { cardId: cid("hero"), ...box }, anchor: { x: 130, y: 25 } }),
      makeMark("m7", { target: { cardId: null, ...box } }),
      pinned("m8", { kind: "shape", id: "ghost" }),
    ];
    const seqs = new Map(marks.map((m: MarkRecord) => [m.id, m.feedbackSeq ?? m.seq]));
    const free = (id: string) => ({
      ...marks.find((m) => m.id === id),
      feedbackSeq: seqs.get(mid(id)),
      target: { cardId: null, x: 130, y: 25, w: 0, h: 0 },
    });
    expect(detachRemovedTargets(scene, bare, marks)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"].map(free));
    expect(detachRemovedTargets(scene, scene, marks)).toEqual([]);
    expect(detachRemovedTargets(bare, scene, marks)).toEqual([]);
    const withoutShape = { ...scene, canvasShapes: [] };
    expect(detachRemovedTargets(scene, withoutShape, marks).map((m) => m.id)).toEqual(["m1"]);
  });
});
