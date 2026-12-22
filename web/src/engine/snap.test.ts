import { describe, expect, it } from "vitest";
import type { Board, Card, InkShape } from "../types";
import { boundFollowers, followInkBindings, followLinesShifted, resolveBindings, resolveBindingsFrom } from "./followBindings";
import { createSnapTargetIndex, findSnap, findSnapIndexed } from "./snap";
import { placeEndpoint, rebindMovedLines, snapLineEnds } from "./lineBindings";
import { portPoint, snapPorts, snapTargets, targetKey, targetMap, type SnapTarget } from "./snapTargets";
import { shiftTargets } from "./snapTargets.reference";

const box = (over: Partial<SnapTarget> = {}): SnapTarget => ({ kind: "shape", id: "r", bounds: { x: 0, y: 0, w: 100, h: 50 }, rotation: 0, outline: "rect", ...over });
const card = (id: string, x: number, y: number, w = 200, h = 100): Card => ({ id, kind: "html", title: id, rev: 1, order: 0, frame: { x, y, w, h } });
const arrow = (over: Partial<Extract<InkShape, { x1: number }>> = {}) => ({ id: "a", seed: 1, x1: 0, y1: 0, x2: 10, y2: 10, ...over, kind: "arrow" as const });
const board = (over: Partial<Board>): Board => ({ cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0, ...over });
const close = (p: { x: number; y: number }, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x);
  expect(p.y).toBeCloseTo(y);
};

describe("snap ports", () => {
  it("puts eight ports on a box's corners and edge midpoints, clockwise from the top", () => {
    expect(snapPorts(box()).map((p) => [p.anchor, p.point.x, p.point.y])).toEqual([
      ["n", 50, 0],
      ["ne", 100, 0],
      ["e", 100, 25],
      ["se", 100, 50],
      ["s", 50, 50],
      ["sw", 0, 50],
      ["w", 0, 25],
      ["nw", 0, 0],
    ]);
  });

  it("keeps diagonal ports on an ellipse or diamond outline", () => {
    close(portPoint(box({ outline: "ellipse" }), "ne"), 50 + 50 * Math.SQRT1_2, 25 - 25 * Math.SQRT1_2);
    close(portPoint(box({ outline: "diamond" }), "se"), 75, 37.5);
    expect(portPoint(box({ outline: "diamond" }), "e")).toEqual({ x: 100, y: 25 });
  });

  it("rotates ports with the shape", () => {
    close(portPoint(box({ rotation: Math.PI / 2 }), "e"), 50, 75);
  });
});

describe("findSnap", () => {
  const z = 1;
  const threshold = 28 / z;

  it("snaps to the nearest port of a target in magnetic range, and ignores far points", () => {
    const hit = findSnap({ x: 120, y: 22 }, [box()], threshold);
    expect(hit && [hit.target.id, hit.anchor, hit.point]).toEqual(["r", "e", { x: 100, y: 25 }]);
    expect(findSnap({ x: 129, y: 25 }, [box()], threshold)).toBeNull();
    expect(findSnap({ x: 129, y: 25 }, [box()], 30)?.anchor).toBe("e");
  });

  it("prefers the closer target, and the smaller one when both contain the point", () => {
    const inner = box({ kind: "card", id: "c", bounds: { x: 10, y: 10, w: 40, h: 20 } });
    const outer = box({ id: "big", bounds: { x: 0, y: 0, w: 400, h: 400 } });
    expect(findSnap({ x: 20, y: 15 }, [outer, inner], threshold)?.target.id).toBe("c");
    expect(findSnap({ x: 20, y: 15 }, [inner, outer], threshold)?.target.id).toBe("c");
    const near = box({ id: "near", bounds: { x: 0, y: 100, w: 10, h: 10 } });
    expect(findSnap({ x: 5, y: 95 }, [box(), near], threshold)?.target.id).toBe("near");
  });

  it("binds frames only near their outline, never deep inside", () => {
    const frame = box({ kind: "frame", id: "f", bounds: { x: 0, y: 0, w: 600, h: 400 } });
    expect(findSnap({ x: 300, y: 200 }, [frame], threshold)).toBeNull();
    expect(findSnap({ x: 300, y: 12 }, [frame], threshold)?.anchor).toBe("n");
    expect(findSnap({ x: 300, y: -12 }, [frame], threshold)?.anchor).toBe("n");
  });

  it("honors rotation when measuring proximity, and skips the excluded target", () => {
    const tall = box({ rotation: Math.PI / 2 });
    expect(findSnap({ x: 50, y: 90 }, [tall], threshold)?.anchor).toBe("e");
    expect(findSnap({ x: 120, y: 25 }, [tall], threshold)).toBeNull();
    expect(findSnap({ x: 120, y: 25 }, [box()], threshold, targetKey("shape", "r"))).toBeNull();
  });
});

describe("snapTargets", () => {
  it("collects cards, frames, closed shapes, and non-empty textboxes but never lines, strokes, or blank text", () => {
    const b = board({
      cards: [card("c", 0, 0)],
      frames: [{ id: "f", name: "F", x: 0, y: 0, w: 10, h: 10 }],
      ink: [
        { id: "e", seed: 1, kind: "ellipse", x1: 10, y1: 10, x2: 0, y2: 0, rotation: 0.5 },
        { id: "d", seed: 1, kind: "diamond", x1: 0, y1: 0, x2: 4, y2: 4 },
        arrow(),
        { id: "t", seed: 1, kind: "text", x: 0, y: 10, text: "hi", size: 10, rotation: 0.25 },
        { id: "blank", seed: 1, kind: "text", x: 0, y: 10, text: "  ", size: 10 },
      ],
    });
    expect(snapTargets(b).map((t) => [t.kind, t.id, t.outline, t.rotation])).toEqual([
      ["card", "c", "rect", 0],
      ["frame", "f", "rect", 0],
      ["shape", "e", "ellipse", 0.5],
      ["shape", "d", "diamond", 0],
      ["shape", "t", "rect", 0.25],
    ]);
    expect(snapTargets(b)[2]?.bounds).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });

  it("shifts only the moved targets", () => {
    const [a, b] = shiftTargets([box(), box({ id: "s" })], new Set([targetKey("shape", "s")]), 5, 7);
    expect(a?.bounds.x).toBe(0);
    expect(b?.bounds).toEqual({ x: 5, y: 7, w: 100, h: 50 });
  });
});

describe("placeEndpoint", () => {
  it("glues an endpoint to the hit port, and cuts it loose without a hit", () => {
    const hit = findSnap({ x: 98, y: 20 }, [box()], 28)!;
    const bound = placeEndpoint(arrow(), "end", { x: 98, y: 20 }, hit);
    expect(bound).toMatchObject({ x2: 100, y2: 25, endBinding: { targetKind: "shape", targetId: "r", anchor: "e" } });
    const loose = placeEndpoint(bound, "end", { x: 300, y: 300 }, null);
    expect(loose).toMatchObject({ x2: 300, y2: 300 });
    expect(loose).not.toHaveProperty("endBinding");
    expect(placeEndpoint(bound, "start", { x: 1, y: 2 }, null)).toMatchObject({ x1: 1, y1: 2, endBinding: bound.endBinding });
  });
});

describe("live bindings", () => {
  const rect: InkShape = { id: "r", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 100, y2: 50 };
  const bound = arrow({
    x1: 300,
    y1: 25,
    x2: 100,
    y2: 25,
    startBinding: { targetKind: "card", targetId: "c", anchor: "w" },
    endBinding: { targetKind: "shape", targetId: "r", anchor: "e" },
  });
  const b = board({ cards: [card("c", 300, -25)], ink: [rect, bound] });

  it("is a no-op on a board whose bindings already sit on their ports", () => {
    expect(resolveBindings(b)).toBe(b);
    const plain = board({ ink: [rect, arrow()] });
    expect(resolveBindings(plain)).toBe(plain);
  });

  it("resolveBindingsFrom skips work when card geometry, frames, and ink are unchanged and resolves when they change", () => {
    const metaOnly = { ...b, cards: [{ ...b.cards[0]!, rev: 2, title: "updated" }], seq: 2 };
    expect(resolveBindingsFrom(b, metaOnly)).toBe(metaOnly);

    const addedCard = { ...b, cards: [...b.cards, card("d", 700, 0)] };
    expect(resolveBindingsFrom(b, addedCard)).toBe(addedCard);

    const movedCard = { ...b, cards: [card("c", 350, -25)] };
    expect(resolveBindingsFrom(b, movedCard).ink[1]).toMatchObject({ x1: 350, y1: 25 });

    const deletedCard = { ...b, cards: [] };
    const detached = resolveBindingsFrom(b, deletedCard);
    expect(detached.ink[1]).not.toHaveProperty("startBinding");

    const frameBound = arrow({
      x1: 100,
      y1: 25,
      x2: 200,
      y2: 25,
      startBinding: { targetKind: "frame", targetId: "f1", anchor: "e" },
    });
    const withFrame = board({ frames: [{ id: "f1", name: "F", x: 0, y: 0, w: 100, h: 50 }], ink: [frameBound] });
    const movedFrame = { ...withFrame, frames: [{ id: "f1", name: "F", x: 20, y: 0, w: 100, h: 50 }] };
    expect(resolveBindingsFrom(withFrame, movedFrame).ink[0]).toMatchObject({ x1: 120, y1: 25 });
  });

  it("follows a target that moves or resizes", () => {
    const moved = resolveBindings({ ...b, ink: [{ ...rect, x1: 0, y1: 100, x2: 100, y2: 150 }, bound] });
    expect(moved.ink[1]).toMatchObject({ x1: 300, y1: 25, x2: 100, y2: 125 });
    const resized = resolveBindings({ ...b, cards: [card("c", 400, -25, 50, 300)] });
    expect(resized.ink[1]).toMatchObject({ x1: 400, y1: 125, x2: 100, y2: 25 });
  });

  it("drops a binding whose target is gone without deleting the arrow", () => {
    const out = resolveBindings({ ...b, cards: [] });
    expect(out.ink).toHaveLength(2);
    expect(out.ink[1]).not.toHaveProperty("startBinding");
    expect(out.ink[1]).toMatchObject({ x1: 300, y1: 25, endBinding: bound.endBinding });
  });

  it("shifts a curve by the mean endpoint motion and bakes rotation", () => {
    const curved = { ...bound, curve: { x: 200, y: 0 } };
    const out = resolveBindings({ ...b, ink: [{ ...rect, y1: 10, y2: 60 }, curved] });
    expect(out.ink[1]).toMatchObject({ x2: 100, y2: 35, curve: { x: 200, y: 5 } });
    const rotated = resolveBindings({ ...b, ink: [rect, { ...bound, rotation: Math.PI }] });
    expect(rotated.ink[1]).toMatchObject({ rotation: 0, x1: 300, y1: 25, x2: 100, y2: 25 });
  });

  it("previews followers against shifted targets and leaves skipped ink alone", () => {
    const targets = targetMap(shiftTargets(snapTargets(b), new Set([targetKey("card", "c")]), 10, 0));
    expect(followInkBindings(b.ink, targets)[1]).toMatchObject({ x1: 310 });
    expect(followInkBindings(b.ink, targets, new Set(["a"]))).toBe(b.ink);
    expect(boundFollowers(b.ink, new Set([targetKey("card", "c")]), new Set())).toEqual(["a"]);
    expect(boundFollowers(b.ink, new Set([targetKey("card", "c")]), new Set(["a"]))).toEqual([]);
    expect(boundFollowers(b.ink, new Set([targetKey("frame", "c")]), new Set())).toEqual([]);
  });

  it("re-snaps a line moved on its own, keeping ends glued to items that moved along", () => {
    const loose = arrow({ x1: 500, y1: 500, x2: 600, y2: 600 });
    const moved = snapLineEnds({ ...loose, x2: 105, y2: 30 }, snapTargets(b), 28, new Set());
    expect(moved.hits.map((h) => h.anchor)).toEqual(["e"]);
    expect(moved.line).toMatchObject({ x2: 100, y2: 25, endBinding: { targetId: "r", anchor: "e" } });
    expect(moved.line).not.toHaveProperty("startBinding");
    const carried = snapLineEnds({ ...bound, x1: 900, y1: 900 }, snapTargets(b), 28, new Set([targetKey("card", "c")]));
    expect(carried.line.startBinding).toEqual(bound.startBinding);
    const out = rebindMovedLines({ ...b, ink: [rect, { ...bound, x1: 900, y1: 900, x2: 905, y2: 905 }] }, new Set(["a"]), new Set(), 28);
    expect(out.ink[1]).not.toHaveProperty("startBinding");
    expect(out.ink[1]).not.toHaveProperty("endBinding");
    expect(rebindMovedLines(b, new Set(), new Set(), 28)).toBe(b);
  });

  it("never glues both ends of one line to the same item", () => {
    const short = arrow({ x1: 40, y1: 20, x2: 60, y2: 20 });
    const { line } = snapLineEnds(short, snapTargets(board({ ink: [rect] })), 28, new Set());
    expect(line.startBinding?.targetId).toBe("r");
    expect(line).not.toHaveProperty("endBinding");
  });

  it("findSnapIndexed and followLinesShifted match their unindexed counterparts", () => {
    const targets: SnapTarget[] = [
      box({ kind: "card", id: "c1", bounds: { x: 0, y: 0, w: 200, h: 100 } }),
      box({ kind: "shape", id: "rot", bounds: { x: 260, y: 20, w: 100, h: 50 }, rotation: Math.PI / 4, outline: "ellipse" }),
      box({ kind: "frame", id: "f1", bounds: { x: -40, y: -40, w: 500, h: 300 } }),
    ];
    const index = createSnapTargetIndex(targets);
    for (const p of [
      { x: 210, y: 45 },
      { x: 310, y: 45 },
      { x: -35, y: 50 },
      { x: 900, y: 900 },
    ]) {
      expect(findSnapIndexed(p, index, 28)).toEqual(findSnap(p, targets, 28));
      expect(findSnapIndexed(p, index, 28, "card:c1")).toEqual(findSnap(p, targets, 28, "card:c1"));
    }

    const baseIndex = createSnapTargetIndex(snapTargets(b));
    const carried = new Set([targetKey("card", "c")]);
    const shifted = followLinesShifted([bound], baseIndex.byKey, carried, 25, -15);
    const expected = followInkBindings(b.ink, targetMap(shiftTargets(snapTargets(b), carried, 25, -15)))[1];
    expect(shifted[0]).toEqual(expected);
  });
});
