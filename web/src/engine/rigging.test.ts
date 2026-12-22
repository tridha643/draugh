import { describe, expect, it } from "vitest";
import type { Card, InkShape } from "../types";
import type { TextFontFamily } from "../../../src/domain/text-fonts";
import {
  alignSelection,
  cursorForRigHandle,
  distributeSelection,
  duplicateInkShapes,
  moveEndpoint,
  nudgeSelection,
  reorderInkShapes,
  resizeBounds,
  locksAspect,
  resizeSelection,
  rotateSelection,
  translateShape,
} from "./rigging";
import { arrowHeadLength, arrowTangentFrom, clampTextSize, controlThrough, elbowPoints, findTopInkAt, hitTestInkSegment, hitTestInkShape, segmentToSegmentDistance, lineMidpoint, linePolyline, lineRouting, isFilled, lineEndpoints, MAX_TEXT_SIZE, MIN_TEXT_SIZE, normalizeDegrees, restyleShape, rigFrame, rigHandlePoint, rotatedShapeBounds, selectInMarquee, selectionBounds, setLineRouting, inkShapeBounds, smoothLinePaths, type RigItem, type RigLineShape, type RigShape } from "./riggingGeometry";

const card = (id: string, x: number, y: number, w: number, h: number): RigItem => ({ id, frame: { x, y, w, h } });
const rect = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<RigShape> = {}): RigShape =>
  ({ id, seed: 1, kind: "rect", x1, y1, x2, y2, ...extra }) as RigShape;
const diamond = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<RigShape> = {}): RigShape =>
  ({ id, seed: 1, kind: "diamond", x1, y1, x2, y2, ...extra }) as RigShape;
const ellipse = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<RigShape> = {}): RigShape =>
  ({ id, seed: 1, kind: "ellipse", x1, y1, x2, y2, ...extra }) as RigShape;
const line = (id: string, x1: number, y1: number, x2: number, y2: number, kind: "line" | "arrow" = "line"): RigLineShape => ({ id, seed: 1, kind, x1, y1, x2, y2 });
const stroke = (id: string, pts: [number, number][], size = 4): RigShape => ({ id, seed: 1, kind: "stroke", size, points: pts.map(([x, y]) => [x, y, 0.5] as const) });
const text = (id: string, x: number, y: number, t: string, size = 20): RigShape => ({ id, seed: 1, kind: "text", x, y, text: t, size });
const ids = (...xs: string[]): ReadonlySet<string> => new Set(xs);
const NONE = ids();
const near = (a: number, b: number): void => expect(a).toBeCloseTo(b, 6);
const nearBounds = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): void => {
  near(a.x, b.x);
  near(a.y, b.y);
  near(a.w, b.w);
  near(a.h, b.h);
};

describe("structural compatibility", () => {
  it("accepts real Card and InkShape values", () => {
    const c: Card = { id: "c", kind: "md", title: "t", rev: 1, order: 0, frame: { x: 0, y: 0, w: 200, h: 100 } };
    const s: InkShape = { id: "s", seed: 1, kind: "rect", x1: 300, y1: 0, x2: 400, y2: 50 };
    const b = selectionBounds([c], [s]);
    expect(b).toEqual({ x: 0, y: 0, w: 400, h: 100 });
    const r = nudgeSelection([c], [s], ids("c"), ids("s"), 1, 1);
    const typed: readonly Card[] = r.cards;
    expect(typed[0]?.title).toBe("t");
  });
});

describe("inkShapeBounds", () => {
  it("covers stroke points", () => {
    expect(inkShapeBounds(stroke("a", [[10, 5], [30, 40], [0, 20]]))).toEqual({ x: 0, y: 5, w: 30, h: 35 });
  });
  it("normalizes reversed rough endpoints", () => {
    expect(inkShapeBounds(rect("a", 50, 60, 10, 20))).toEqual({ x: 10, y: 20, w: 40, h: 40 });
  });
  it("measures text from the baseline, multi-line aware", () => {
    expect(inkShapeBounds(text("t", 0, 20, "abcd"))).toEqual({ x: 0, y: 0, w: 40, h: 25 });
    expect(inkShapeBounds(text("t", 0, 20, "ab\nabcdef"))).toEqual({ x: 0, y: 0, w: 60, h: 50 });
  });
  it("widens mono text boxes; Excalifont and sans share the default advance", () => {
    const at = (fontFamily?: TextFontFamily) => inkShapeBounds({ id: "t", seed: 1, kind: "text", x: 0, y: 20, text: "abcd", size: 20, ...(fontFamily ? { fontFamily } : {}) }).w;
    expect([at(), at("excalidraw"), at("sans"), at("mono")]).toEqual([40, 40, 40, 48]);
    expect(at("tldraw")).toBe(44);
  });
  it("rotatedShapeBounds swaps extents at 90°", () => {
    nearBounds(rotatedShapeBounds(rect("a", 0, 0, 100, 20, { rotation: Math.PI / 2 })), { x: 40, y: -40, w: 20, h: 100 });
  });
});

describe("restyleShape", () => {
  it("sets fontFamily only on text shapes and fillStyle only on closed shapes", () => {
    const label = text("t", 0, 20, "abcd");
    const box = rect("r", 0, 0, 10, 10);
    const pen = stroke("s", [[0, 0]]);
    expect(restyleShape(label, { fontFamily: "mono", color: "#2f3cff" })).toEqual({ ...label, fontFamily: "mono", color: "#2f3cff" });
    expect(restyleShape(box, { fontFamily: "mono", opacity: 0.6 })).toEqual({ ...box, opacity: 0.6 });
    expect(restyleShape(pen, { fontFamily: "sans", fillStyle: "solid" })).toEqual(pen);
    expect(restyleShape(box, { fillStyle: "solid" })).toEqual({ ...box, fillStyle: "solid" });
    expect(restyleShape(label, { fillStyle: "solid" })).toEqual(label);
    expect(restyleShape({ ...label, fontFamily: "sans" } as RigShape, { strokeWidth: 2 })).toEqual({ ...label, fontFamily: "sans", strokeWidth: 2 });
  });
});

describe("selectionBounds / rigFrame", () => {
  it("returns null for an empty selection", () => {
    expect(selectionBounds([], [])).toBeNull();
    expect(rigFrame([], [])).toBeNull();
  });
  it("unions mixed cards and shapes", () => {
    expect(selectionBounds([card("c", 0, 0, 100, 100)], [rect("r", 150, -20, 200, 50)])).toEqual({ x: 0, y: -20, w: 200, h: 120 });
  });
  it("keeps a lone shape's rotation and unrotated box", () => {
    const f = rigFrame([], [rect("r", 0, 0, 100, 50, { rotation: 0.5 })]);
    expect(f).toEqual({ bounds: { x: 0, y: 0, w: 100, h: 50 }, rotation: 0.5 });
  });
  it("rigHandlePoint rotates handles around the box center", () => {
    const p = rigHandlePoint({ bounds: { x: 0, y: 0, w: 100, h: 100 }, rotation: Math.PI / 2 }, "n");
    near(p.x, 100);
    near(p.y, 50);
  });
});

describe("hitTestInkShape", () => {
  it("strokes hit within tolerance + half size", () => {
    const s = stroke("s", [[0, 0], [100, 0]], 4);
    expect(hitTestInkShape(s, { x: 50, y: 5 }, 3)).toBe(true);
    expect(hitTestInkShape(s, { x: 50, y: 6 }, 3)).toBe(false);
  });
  it("rect outline vs interior honours fill", () => {
    const r = rect("r", 0, 0, 100, 100);
    expect(hitTestInkShape(r, { x: 2, y: 50 }, 4)).toBe(true);
    expect(hitTestInkShape(r, { x: 50, y: 50 }, 4)).toBe(false);
    expect(hitTestInkShape(rect("r", 0, 0, 100, 100, { fillStyle: "hachure" }), { x: 50, y: 50 }, 4)).toBe(true);
    expect(hitTestInkShape(rect("r", 0, 0, 100, 100, { fillStyle: "none" }), { x: 50, y: 50 }, 4)).toBe(false);
  });
  it("diamond edges and interior; corners of its box miss", () => {
    const d = diamond("d", 0, 0, 100, 100);
    expect(hitTestInkShape(d, { x: 25, y: 25 }, 2)).toBe(true);
    expect(hitTestInkShape(d, { x: 50, y: 50 }, 2)).toBe(false);
    expect(hitTestInkShape(d, { x: 5, y: 5 }, 2)).toBe(false);
    expect(hitTestInkShape(diamond("d", 0, 0, 100, 100, { fillStyle: "solid" }), { x: 50, y: 50 }, 2)).toBe(true);
  });
  it("ellipse uses the ellipse equation", () => {
    const e = ellipse("e", 0, 0, 200, 100);
    expect(hitTestInkShape(e, { x: 200, y: 50 }, 2)).toBe(true);
    expect(hitTestInkShape(e, { x: 100, y: 1 }, 2)).toBe(true);
    expect(hitTestInkShape(e, { x: 100, y: 50 }, 2)).toBe(false);
    expect(hitTestInkShape(e, { x: 5, y: 5 }, 2)).toBe(false);
  });
  it("line/arrow use segment distance", () => {
    expect(hitTestInkShape(line("l", 0, 0, 100, 100, "arrow"), { x: 50, y: 52 }, 2)).toBe(true);
    expect(hitTestInkShape(line("l", 0, 0, 100, 100), { x: 50, y: 60 }, 2)).toBe(false);
  });
  it("text hits its box", () => {
    expect(hitTestInkShape(text("t", 0, 20, "abcd"), { x: 30, y: 10 }, 0)).toBe(true);
    expect(hitTestInkShape(text("t", 0, 20, "abcd"), { x: 50, y: 10 }, 0)).toBe(false);
  });
  it("un-rotates the point for rotated shapes", () => {
    // 200×20 bar centered at (100, 10); rotated 90° it becomes a vertical bar through x=100.
    const r = rect("r", 0, 0, 200, 20, { rotation: Math.PI / 2, fillStyle: "hachure" });
    expect(hitTestInkShape(r, { x: 100, y: 90 }, 0)).toBe(true);
    expect(hitTestInkShape(r, { x: 180, y: 10 }, 0)).toBe(false);
    const l = line("l", 0, 0, 100, 0);
    expect(hitTestInkShape({ ...l, rotation: Math.PI / 2 }, { x: 50, y: 40 }, 1)).toBe(true);
    expect(hitTestInkShape({ ...l, rotation: Math.PI / 2 }, { x: 90, y: 0 }, 1)).toBe(false);
  });
  it("findTopInkAt returns the last painted hit", () => {
    const shapes = [rect("a", 0, 0, 100, 100, { fillStyle: "hachure" }), rect("b", 50, 50, 150, 150, { fillStyle: "hachure" })];
    expect(findTopInkAt(shapes, { x: 75, y: 75 }, 0)?.id).toBe("b");
    expect(findTopInkAt(shapes, { x: 10, y: 10 }, 0)?.id).toBe("a");
    expect(findTopInkAt(shapes, { x: 500, y: 500 }, 0)).toBeNull();
  });
  it("isFilled ignores open shapes", () => {
    expect(isFilled(line("l", 0, 0, 1, 1))).toBe(false);
    expect(isFilled(rect("r", 0, 0, 1, 1, { fillStyle: "hachure" }))).toBe(true);
  });
});

describe("selectInMarquee", () => {
  it("collects touching cards and ink", () => {
    const bounds = rotatedShapeBounds(rect("s1", 60, 60, 80, 80));
    const r = selectInMarquee([card("c1", 0, 0, 50, 50), card("c2", 500, 500, 50, 50)], [
      { id: "s1", bounds, clip: undefined },
      { id: "s2", bounds: rotatedShapeBounds(rect("s2", 900, 900, 950, 950)), clip: undefined },
      { id: "clipped", bounds, clip: { x: 72, y: 72, w: 8, h: 8 } },
      { id: "empty", bounds, clip: { x: 60, y: 60, w: 0, h: 8 } },
    ], { x: 40, y: 40, w: 30, h: 30 });
    expect(r).toEqual({ cardIds: ["c1"], inkIds: ["s1"] });
  });
});

describe("resizeBounds", () => {
  const start = { x: 0, y: 0, w: 100, h: 50 };
  it("moves only the dragged edges", () => {
    expect(resizeBounds(start, "se", 20, 10)).toEqual({ x: 0, y: 0, w: 120, h: 60 });
    expect(resizeBounds(start, "nw", 20, 10)).toEqual({ x: 20, y: 10, w: 80, h: 40 });
    expect(resizeBounds(start, "n", 99, -10)).toEqual({ x: 0, y: -10, w: 100, h: 60 });
    expect(resizeBounds(start, "e", 30, 99)).toEqual({ x: 0, y: 0, w: 130, h: 50 });
    expect(resizeBounds(start, "s", 99, 5)).toEqual({ x: 0, y: 0, w: 100, h: 55 });
    expect(resizeBounds(start, "w", -10, 99)).toEqual({ x: -10, y: 0, w: 110, h: 50 });
    expect(resizeBounds(start, "ne", 10, 10)).toEqual({ x: 0, y: 10, w: 110, h: 40 });
    expect(resizeBounds(start, "sw", 10, 10)).toEqual({ x: 10, y: 0, w: 90, h: 60 });
  });
  it("Shift locks aspect on corners only", () => {
    expect(resizeBounds(start, "se", 100, 0, { shiftKey: true })).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    expect(resizeBounds(start, "nw", -100, 0, { shiftKey: true })).toEqual({ x: -100, y: -50, w: 200, h: 100 });
    expect(resizeBounds(start, "e", 100, 0, { shiftKey: true })).toEqual({ x: 0, y: 0, w: 200, h: 50 });
  });
  it("Alt resizes symmetrically around the center", () => {
    expect(resizeBounds(start, "e", 10, 0, { altKey: true })).toEqual({ x: -10, y: 0, w: 120, h: 50 });
    expect(resizeBounds(start, "se", 10, 10, { altKey: true })).toEqual({ x: -10, y: -10, w: 120, h: 70 });
  });
  it("clamps to the minimum without flipping", () => {
    expect(resizeBounds(start, "se", -500, -500, {}, { w: 24, h: 24 })).toEqual({ x: 0, y: 0, w: 24, h: 24 });
    expect(resizeBounds(start, "nw", 500, 500, {}, { w: 24, h: 24 })).toEqual({ x: 76, y: 26, w: 24, h: 24 });
    expect(resizeBounds(start, "se", -500, -500, { shiftKey: true }, { w: 24, h: 24 })).toEqual({ x: 0, y: 0, w: 48, h: 24 });
  });
});

describe("resizeSelection", () => {
  it("scales a group of cards and shapes proportionally from the anchor", () => {
    const cards = [card("c", 0, 0, 200, 200)];
    const shapes = [rect("r", 200, 100, 400, 200), stroke("s", [[0, 300], [400, 400]]), line("l", 0, 400, 400, 400)];
    const r = resizeSelection({ cards, shapes, selectedCardIds: ids("c"), selectedInkIds: ids("r", "s", "l"), handle: "se", startPointer: { x: 400, y: 400 }, pointer: { x: 800, y: 800 } });
    expect(r.bounds).toEqual({ x: 0, y: 0, w: 800, h: 800 });
    expect(r.cards[0]!.frame).toEqual({ x: 0, y: 0, w: 400, h: 400 });
    expect(r.shapes[0]).toMatchObject({ x1: 400, y1: 200, x2: 800, y2: 400 });
    expect((r.shapes[1] as Extract<RigShape, { kind: "stroke" }>).points).toEqual([[0, 600, 0.5], [800, 800, 0.5]]);
    expect(r.shapes[2]).toMatchObject({ x1: 0, y1: 800, x2: 800, y2: 800 });
  });
  it("scales text position and size around the anchor", () => {
    const shapes = [text("t", 0, 20, "abcd")]; // box 0,0 40×25
    const r = resizeSelection({ cards: [], shapes, selectedCardIds: NONE, selectedInkIds: ids("t"), handle: "se", startPointer: { x: 40, y: 25 }, pointer: { x: 80, y: 50 } });
    expect(r.shapes[0]).toMatchObject({ x: 0, y: 40, size: 40 });
    nearBounds(inkShapeBounds(r.shapes[0]!), { x: 0, y: 0, w: 80, h: 50 });
  });
  it("Shift and Alt pass through", () => {
    const shapes = [rect("r", 0, 0, 100, 50)];
    const a = resizeSelection({ cards: [], shapes, selectedCardIds: NONE, selectedInkIds: ids("r"), handle: "se", startPointer: { x: 100, y: 50 }, pointer: { x: 200, y: 50 }, shiftKey: true });
    expect(a.shapes[0]).toMatchObject({ x1: 0, y1: 0, x2: 200, y2: 100 });
    const b = resizeSelection({ cards: [], shapes, selectedCardIds: NONE, selectedInkIds: ids("r"), handle: "e", startPointer: { x: 100, y: 25 }, pointer: { x: 120, y: 25 }, altKey: true });
    expect(b.shapes[0]).toMatchObject({ x1: -20, x2: 120 });
  });
  it("enforces 24×24 for shapes and 160×120 for cards", () => {
    const s = resizeSelection({ cards: [], shapes: [rect("r", 0, 0, 100, 100)], selectedCardIds: NONE, selectedInkIds: ids("r"), handle: "se", startPointer: { x: 100, y: 100 }, pointer: { x: -900, y: -900 } });
    expect(s.bounds).toEqual({ x: 0, y: 0, w: 24, h: 24 });
    const c = resizeSelection({ cards: [card("c", 0, 0, 400, 300)], shapes: [], selectedCardIds: ids("c"), selectedInkIds: NONE, handle: "se", startPointer: { x: 400, y: 300 }, pointer: { x: 0, y: 0 } });
    expect(c.cards[0]!.frame).toEqual({ x: 0, y: 0, w: 160, h: 120 });
  });
  it("keeps card frame fields beyond the bounds, such as heightMode", () => {
    const auto = { id: "a", frame: { x: 0, y: 0, w: 400, h: 300, heightMode: "auto" } };
    const r = resizeSelection({ cards: [auto], shapes: [], selectedCardIds: ids("a"), selectedInkIds: NONE, handle: "e", startPointer: { x: 400, y: 150 }, pointer: { x: 300, y: 150 } });
    expect(r.cards[0]!.frame).toEqual({ x: 0, y: 0, w: 300, h: 300, heightMode: "auto" });
  });
  it("lets image cards shrink to 64×48 while other cards stop at 160×120", () => {
    const img = { ...card("i", 0, 0, 400, 300), kind: "image" };
    const r = resizeSelection({ cards: [img], shapes: [], selectedCardIds: ids("i"), selectedInkIds: NONE, handle: "e", startPointer: { x: 400, y: 150 }, pointer: { x: -900, y: 150 } });
    expect(r.cards[0]!.frame).toEqual({ x: 0, y: 0, w: 64, h: 300 });
    const s = resizeSelection({ cards: [img], shapes: [], selectedCardIds: ids("i"), selectedInkIds: NONE, handle: "s", startPointer: { x: 200, y: 300 }, pointer: { x: 200, y: -900 } });
    expect(s.cards[0]!.frame.h).toBe(48);
  });
  it("keeps a lone image's aspect on corner drags (Shift frees it), shrinking and growing smoothly", () => {
    const img = { ...card("i", 0, 0, 400, 300), kind: "image" };
    const base = { cards: [img], shapes: [], selectedCardIds: ids("i"), selectedInkIds: NONE, startPointer: { x: 400, y: 300 } };
    expect(resizeSelection({ ...base, handle: "se", pointer: { x: 120, y: 260 } }).cards[0]!.frame).toEqual({ x: 0, y: 0, w: 120, h: 90 });
    expect(resizeSelection({ ...base, handle: "se", pointer: { x: 800, y: 320 } }).cards[0]!.frame).toEqual({ x: 0, y: 0, w: 800, h: 600 });
    expect(resizeSelection({ ...base, handle: "se", pointer: { x: 0, y: 0 } }).cards[0]!.frame).toEqual({ x: 0, y: 0, w: 64, h: 48 });
    expect(resizeSelection({ ...base, handle: "se", pointer: { x: 120, y: 260 }, shiftKey: true }).cards[0]!.frame).toEqual({ x: 0, y: 0, w: 120, h: 260 });
    const nw = resizeSelection({ ...base, startPointer: { x: 0, y: 0 }, handle: "nw", pointer: { x: 200, y: 10 } });
    expect(nw.cards[0]!.frame).toEqual({ x: 200, y: 150, w: 200, h: 150 });
  });
  it("locks aspect by default for a lone image card or lone textbox", () => {
    const img = { ...card("i", 0, 0, 40, 30), kind: "image" };
    const txt: RigShape = { id: "t", seed: 1, kind: "text", x: 0, y: 20, text: "hello", size: 20 };
    expect(locksAspect([img], [])).toBe(true);
    expect(locksAspect([img], [], true)).toBe(false);
    expect(locksAspect([], [txt])).toBe(true);
    expect(locksAspect([], [txt], true)).toBe(false);
    expect(locksAspect([img, card("c", 0, 0, 1, 1)], [])).toBe(false);
    expect(locksAspect([img], [rect("r", 0, 0, 1, 1)])).toBe(false);
    expect(locksAspect([card("c", 0, 0, 1, 1)], [], true)).toBe(true);
  });

  it("enforces bounded uniform size scaling when resizing a lone textbox", () => {
    expect(clampTextSize(2)).toBe(MIN_TEXT_SIZE);
    expect(clampTextSize(400)).toBe(MAX_TEXT_SIZE);
    const txt: RigShape = { id: "t", seed: 1, kind: "text", x: 0, y: 24, text: "hello", size: 24 };
    const startBox = inkShapeBounds(txt);
    const tiny = resizeSelection({
      cards: [],
      shapes: [txt],
      selectedCardIds: NONE,
      selectedInkIds: ids("t"),
      handle: "se",
      startPointer: { x: startBox.w, y: startBox.h },
      pointer: { x: 2, y: 2 },
    });
    expect(tiny.shapes[0]?.kind === "text" && tiny.shapes[0].size).toBe(MIN_TEXT_SIZE);
    near(tiny.bounds.w, inkShapeBounds(tiny.shapes[0]!).w);
    near(tiny.bounds.h, inkShapeBounds(tiny.shapes[0]!).h);

    const huge = resizeSelection({
      cards: [],
      shapes: [txt],
      selectedCardIds: NONE,
      selectedInkIds: ids("t"),
      handle: "se",
      startPointer: { x: startBox.w, y: startBox.h },
      pointer: { x: 5000, y: 5000 },
    });
    expect(huge.shapes[0]?.kind === "text" && huge.shapes[0].size).toBe(MAX_TEXT_SIZE);
    near(huge.bounds.w, inkShapeBounds(huge.shapes[0]!).w);
    near(huge.bounds.h, inkShapeBounds(huge.shapes[0]!).h);
  });
  it("leaves unselected items untouched by reference", () => {
    const other = rect("o", 0, 0, 10, 10);
    const r = resizeSelection({ cards: [], shapes: [rect("r", 0, 0, 100, 100), other], selectedCardIds: NONE, selectedInkIds: ids("r"), handle: "e", startPointer: { x: 100, y: 0 }, pointer: { x: 150, y: 0 } });
    expect(r.shapes[1]).toBe(other);
  });
  it("resizes a rotated lone shape along its own axes, keeping the anchor fixed", () => {
    // 100×50 rect rotated 90°. Its local east edge points world-down.
    const r0 = rect("r", 0, 0, 100, 50, { rotation: Math.PI / 2 });
    const anchorBefore = rigHandlePoint(rigFrame([], [r0])!, "w");
    const r = resizeSelection({ cards: [], shapes: [r0], selectedCardIds: NONE, selectedInkIds: ids("r"), handle: "e", startPointer: { x: 0, y: 0 }, pointer: { x: 0, y: 50 } });
    const s = r.shapes[0]!;
    const b = inkShapeBounds(s);
    near(b.w, 150);
    near(b.h, 50);
    expect(s.rotation).toBe(Math.PI / 2);
    const anchorAfter = rigHandlePoint(rigFrame([], [s])!, "w");
    near(anchorAfter.x, anchorBefore.x);
    near(anchorAfter.y, anchorBefore.y);
  });
});

describe("rotateSelection", () => {
  it("rotates a lone shape in place by the swept angle", () => {
    const shapes = [rect("r", 0, 0, 100, 100)];
    const r = rotateSelection({ cards: [], shapes, selectedCardIds: NONE, selectedInkIds: ids("r"), startPointer: { x: 50, y: -50 }, pointer: { x: 150, y: 50 } });
    near(r.angle, Math.PI / 2);
    near(r.shapes[0]!.rotation!, Math.PI / 2);
    expect(inkShapeBounds(r.shapes[0]!)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(r.center).toEqual({ x: 50, y: 50 });
  });
  it("Shift snaps to 15° increments", () => {
    const shapes = [rect("r", 0, 0, 100, 100)];
    const a = (20 * Math.PI) / 180;
    const pointer = { x: 50 + Math.sin(a) * 100, y: 50 - Math.cos(a) * 100 };
    const r = rotateSelection({ cards: [], shapes, selectedCardIds: NONE, selectedInkIds: ids("r"), startPointer: { x: 50, y: -50 }, pointer, shiftKey: true });
    near(r.angle, Math.PI / 12);
    expect(normalizeDegrees(r.angle)).toBe(15);
  });
  it("orbits multiple shapes around the group center and spins each", () => {
    const shapes = [rect("a", 0, 0, 20, 20), rect("b", 180, 0, 200, 20)]; // group center (100, 10)
    const r = rotateSelection({ cards: [], shapes, selectedCardIds: NONE, selectedInkIds: ids("a", "b"), startPointer: { x: 200, y: 10 }, pointer: { x: 100, y: 110 } });
    near(r.angle, Math.PI / 2);
    const ca = inkShapeBounds(r.shapes[0]!);
    near(ca.x + ca.w / 2, 100);
    near(ca.y + ca.h / 2, -80);
    const cb = inkShapeBounds(r.shapes[1]!);
    near(cb.x + cb.w / 2, 100);
    near(cb.y + cb.h / 2, 100);
    near(r.shapes[0]!.rotation!, Math.PI / 2);
  });
  it("is a no-op for cards-only selections", () => {
    const cards = [card("c", 0, 0, 100, 100)];
    const r = rotateSelection({ cards, shapes: [], selectedCardIds: ids("c"), selectedInkIds: NONE, startPointer: { x: 0, y: 0 }, pointer: { x: 10, y: 10 } });
    expect(r.cards).toBe(cards);
  });
  it("normalizeDegrees wraps into [0, 360)", () => {
    expect(normalizeDegrees(Math.PI / 4)).toBe(45);
    expect(normalizeDegrees(-Math.PI / 4)).toBe(315);
    expect(normalizeDegrees(Math.PI * 2)).toBe(0);
  });
});

describe("moveEndpoint", () => {
  it("moves start or end independently", () => {
    const l = line("l", 0, 0, 100, 0, "arrow");
    expect(moveEndpoint(l, "start", { x: 10, y: 20 })).toMatchObject({ x1: 10, y1: 20, x2: 100, y2: 0, kind: "arrow" });
    expect(moveEndpoint(l, "end", { x: 50, y: 50 })).toMatchObject({ x1: 0, y1: 0, x2: 50, y2: 50 });
  });
  it("Shift snaps the vector angle to 15°, keeping length", () => {
    const l = line("l", 0, 0, 100, 0);
    const m = moveEndpoint(l, "end", { x: 100, y: 10 }, true);
    near(m.y2, 0);
    near(m.x2, Math.hypot(100, 10));
    const d = moveEndpoint(l, "end", { x: 100, y: 95 }, true);
    near(Math.atan2(d.y2, d.x2), Math.PI / 4);
  });
  it("bakes rotation into the endpoints", () => {
    const l = { ...line("l", 0, 0, 100, 0), rotation: Math.PI / 2 };
    expect(lineEndpoints(l).start.x).toBeCloseTo(50);
    const m = moveEndpoint(l, "end", { x: 50, y: 100 });
    expect(m.rotation).toBe(0);
    near(m.x1, 50);
    near(m.y1, -50);
  });
});

describe("nudge / duplicate / reorder", () => {
  it("nudges only selected items", () => {
    const cards = [card("c", 0, 0, 10, 10), card("d", 0, 0, 10, 10)];
    const shapes = [stroke("s", [[0, 0], [1, 1]]), text("t", 0, 0, "x")];
    const r = nudgeSelection(cards, shapes, ids("c"), ids("s", "t"), 10, -1);
    expect(r.cards[0]!.frame).toMatchObject({ x: 10, y: -1 });
    expect(r.cards[1]).toBe(cards[1]);
    expect((r.shapes[0] as Extract<RigShape, { kind: "stroke" }>).points[1]).toEqual([11, 0, 0.5]);
    expect(r.shapes[1]).toMatchObject({ x: 10, y: -1 });
  });
  it("duplicates with fresh ids, seeds and offset", () => {
    let n = 0;
    const shapes = [rect("a", 0, 0, 10, 10), rect("b", 0, 0, 10, 10), line("c", 0, 0, 5, 5)];
    const r = duplicateInkShapes(shapes, ids("a", "c"), 16, () => `n${n++}`, () => 99);
    expect(r.newIds).toEqual(["n0", "n1"]);
    expect(r.shapes.map((s) => s.id)).toEqual(["a", "b", "c", "n0", "n1"]);
    expect(r.shapes[3]).toMatchObject({ x1: 16, y1: 16, seed: 99 });
    const d = duplicateInkShapes(shapes, ids("a"));
    expect(d.newIds[0]).not.toBe("a");
    expect(d.shapes[3]!.seed).not.toBe(Number.NaN);
  });
  it("reorders forward, backward, front and back", () => {
    const shapes = ["a", "b", "c", "d"].map((id) => rect(id, 0, 0, 1, 1));
    const order = (dir: "forward" | "backward" | "front" | "back", sel: string[]): string => reorderInkShapes(shapes, ids(...sel), dir).map((s) => s.id).join("");
    expect(order("forward", ["a"])).toBe("bacd");
    expect(order("forward", ["a", "b"])).toBe("cabd");
    expect(order("forward", ["d"])).toBe("abcd");
    expect(order("backward", ["c"])).toBe("acbd");
    expect(order("backward", ["a"])).toBe("abcd");
    expect(order("front", ["a", "c"])).toBe("bdac");
    expect(order("back", ["b", "d"])).toBe("bdac");
  });
});

describe("align / distribute", () => {
  const cards = [card("c", 0, 0, 100, 100)];
  const shapes = [rect("r", 200, 50, 250, 300), rect("q", 500, 10, 520, 30)];
  it("aligns mixed cards and shapes to every edge and center", () => {
    const all = (mode: Parameters<typeof alignSelection>[4]) => alignSelection(cards, shapes, ids("c"), ids("r", "q"), mode);
    const left = all("left");
    expect(left.cards[0]!.frame.x).toBe(0);
    expect(left.shapes.map((s) => inkShapeBounds(s).x)).toEqual([0, 0]);
    expect(all("right").shapes.map((s) => inkShapeBounds(s).x + inkShapeBounds(s).w)).toEqual([520, 520]);
    expect(all("right").cards[0]!.frame.x).toBe(420);
    expect(all("centerX").cards[0]!.frame.x).toBe(210);
    expect(all("top").shapes.map((s) => inkShapeBounds(s).y)).toEqual([0, 0]);
    expect(all("bottom").cards[0]!.frame.y).toBe(200);
    expect(all("centerY").shapes[1]).toMatchObject({ y1: 140, y2: 160 });
  });
  it("needs at least two items", () => {
    const r = alignSelection(cards, shapes, ids("c"), NONE, "left");
    expect(r.cards).toBe(cards);
  });
  it("distributes ≥3 items with equal gaps, outer items fixed", () => {
    const xs = [card("a", 0, 0, 100, 10), card("b", 120, 0, 50, 10)];
    const ss = [rect("s", 400, 0, 500, 10)];
    const r = distributeSelection(xs, ss, ids("a", "b"), ids("s"), "horizontal");
    expect(r.cards[0]!.frame.x).toBe(0);
    expect(r.cards[1]!.frame.x).toBe(225); // gap = (500 - 250) / 2 = 125
    expect(inkShapeBounds(r.shapes[0]!).x).toBe(400);
    const v = distributeSelection([card("a", 0, 0, 10, 10), card("b", 0, 15, 10, 10), card("c", 0, 100, 10, 10)], [], ids("a", "b", "c"), NONE, "vertical");
    expect(v.cards[1]!.frame.y).toBe(50);
    const two = distributeSelection(xs, [], ids("a", "b"), NONE, "horizontal");
    expect(two.cards).toBe(xs);
  });
});

describe("cursorForRigHandle", () => {
  it("maps handles to resize cursors", () => {
    expect(cursorForRigHandle("e")).toBe("ew-resize");
    expect(cursorForRigHandle("w")).toBe("ew-resize");
    expect(cursorForRigHandle("n")).toBe("ns-resize");
    expect(cursorForRigHandle("nw")).toBe("nwse-resize");
    expect(cursorForRigHandle("se")).toBe("nwse-resize");
    expect(cursorForRigHandle("ne")).toBe("nesw-resize");
    expect(cursorForRigHandle("rotate")).toBe("grab");
    expect(cursorForRigHandle("start")).toBe("move");
  });
  it("turns with the box rotation", () => {
    expect(cursorForRigHandle("e", Math.PI / 2)).toBe("ns-resize");
    expect(cursorForRigHandle("e", Math.PI / 4)).toBe("nwse-resize");
    expect(cursorForRigHandle("nw", Math.PI / 4)).toBe("ns-resize");
    expect(cursorForRigHandle("ne", Math.PI / 4)).toBe("ew-resize");
    expect(cursorForRigHandle("n", -Math.PI / 4)).toBe("nwse-resize");
  });
});

describe("curved / elbow lines and the mid handle", () => {
  it("places the mid handle on the chord midpoint when straight and on the Bezier midpoint when curved", () => {
    expect(lineMidpoint(line("a", 0, 0, 100, 0))).toEqual({ x: 50, y: 0 });
    const curved = { ...line("a", 0, 0, 100, 0), curve: { x: 50, y: 80 } };
    expect(lineMidpoint(curved)).toEqual({ x: 50, y: 40 });
  });

  it("dragging mid bends the curve straight through the pointer", () => {
    const bent = moveEndpoint(line("a", 0, 0, 100, 0), "mid", { x: 40, y: 30 });
    expect(bent.routing).toBe("curved");
    expect(bent.curve).toEqual(controlThrough({ x: 40, y: 30 }, { x: 0, y: 0 }, { x: 100, y: 0 }));
    expect(bent.curve).toEqual({ x: 30, y: 60 });
    expect(lineMidpoint(bent)).toEqual({ x: 40, y: 30 });
    expect(lineRouting(bent)).toBe("curved");
  });

  it("keeps the curve while an endpoint moves and bakes rotation into it", () => {
    const curved = { ...line("a", 0, 0, 100, 0), curve: { x: 50, y: 80 } };
    expect(moveEndpoint(curved, "end", { x: 200, y: 0 }).curve).toEqual({ x: 50, y: 80 });
    const spun = moveEndpoint({ ...curved, rotation: Math.PI }, "mid", { x: 50, y: -40 });
    expect(spun.rotation).toBe(0);
    expect(spun.x1).toBeCloseTo(100);
    expect(lineMidpoint(spun).y).toBeCloseTo(-40);
  });

  it("toggles straight / curved / elbow routing", () => {
    const base = line("a", 0, 0, 100, 0, "arrow");
    const curved = setLineRouting(base, "curved");
    expect(curved.routing).toBe("curved");
    expect(curved.curve).toBeDefined();
    expect(lineMidpoint(curved).y).toBeCloseTo(-20);
    const elbow = setLineRouting(curved, "elbow");
    expect(elbow).toMatchObject({ routing: "elbow", curve: undefined });
    expect(lineRouting(elbow)).toBe("elbow");
    expect(setLineRouting(elbow, "straight")).toMatchObject({ routing: "straight", curve: undefined });
    expect(lineRouting({ ...base, curve: { x: 1, y: 1 }, routing: "straight" })).toBe("straight");
  });

  it("routes elbows orthogonally through the x-midpoint", () => {
    expect(elbowPoints({ x1: 0, y1: 0, x2: 100, y2: 60 })).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 60 },
      { x: 100, y: 60 },
    ]);
    const elbow = { ...line("a", 0, 0, 100, 60), routing: "elbow" as const };
    expect(linePolyline(elbow)).toHaveLength(4);
    expect(hitTestInkShape(elbow, { x: 50, y: 30 }, 2)).toBe(true);
    expect(hitTestInkShape(elbow, { x: 20, y: 40 }, 2)).toBe(false);
  });

  it("hit-tests and bounds the drawn curve, not the chord", () => {
    const curved = { ...line("a", 0, 0, 100, 0), curve: { x: 50, y: 80 } };
    expect(hitTestInkShape(curved, { x: 50, y: 40 }, 2)).toBe(true);
    expect(hitTestInkShape(curved, { x: 50, y: 0 }, 2)).toBe(false);
    expect(inkShapeBounds(curved)).toEqual({ x: 0, y: 0, w: 100, h: 40 });
  });

  it("moves the curve control point with translate", () => {
    const curved = { ...line("a", 0, 0, 100, 0), curve: { x: 50, y: 80 } };
    expect(translateShape(curved, 10, 5).curve).toEqual({ x: 60, y: 85 });
  });

  it("uses a move cursor for the mid handle", () => {
    expect(cursorForRigHandle("mid")).toBe("move");
  });
});

describe("smooth arrow rendering", () => {
  const arrow = { id: "a", seed: 1, kind: "arrow" as const, x1: 0, y1: 0, x2: 100, y2: 50 };

  it("straight is a single M L shaft with a vector chevron head", () => {
    const { shaft, head } = smoothLinePaths(arrow);
    expect(shaft).toBe("M 0 0 L 100 50");
    expect(head).toMatch(/^M [-\d.]+ [-\d.]+ L 100 50 L [-\d.]+ [-\d.]+$/);
  });

  it("curved is a quadratic through the control point; elbow is M H V H", () => {
    expect(smoothLinePaths({ ...arrow, routing: "curved", curve: { x: 20, y: 60 } }).shaft).toBe("M 0 0 Q 20 60 100 50");
    expect(smoothLinePaths({ ...arrow, routing: "elbow" }).shaft).toBe("M 0 0 H 50 V 50 H 100");
    expect(smoothLinePaths({ ...arrow, x2: 33.333, routing: "elbow" }).shaft).toBe("M 0 0 H 16.67 V 50 H 33.33");
  });

  it("plain lines get no head", () => {
    expect(smoothLinePaths({ ...arrow, kind: "line" }).head).toBe("");
  });

  it("aims the head along the final tangent of each routing", () => {
    expect(arrowTangentFrom(arrow)).toEqual({ x: 0, y: 0 });
    expect(arrowTangentFrom({ ...arrow, routing: "curved", curve: { x: 20, y: 60 } })).toEqual({ x: 20, y: 60 });
    expect(arrowTangentFrom({ ...arrow, routing: "curved", curve: { x: 100, y: 50 } })).toEqual({ x: 0, y: 0 });
    expect(arrowTangentFrom({ ...arrow, routing: "elbow" })).toEqual({ x: 50, y: 50 });
    expect(arrowTangentFrom({ ...arrow, x2: 0, routing: "elbow" })).toEqual({ x: 0, y: 0 });
  });

  it("caps the head at 18 units, else 35% of the chord", () => {
    expect(arrowHeadLength(arrow)).toBe(18);
    expect(arrowHeadLength({ ...arrow, x2: 20, y2: 0 })).toBeCloseTo(7);
  });
});

describe("swept hit-testing (eraser path)", () => {
  const stroke = (id: string, pts: [number, number][], size = 2): RigShape => ({ id, seed: 1, kind: "stroke", size, points: pts.map(([x, y]) => [x, y, 0.5] as const) });

  it("segmentToSegmentDistance is 0 for crossing segments and a point test when the probe has no length", () => {
    expect(segmentToSegmentDistance({ x: 0, y: -10 }, { x: 0, y: 10 }, -10, 0, 10, 0)).toBe(0);
    expect(segmentToSegmentDistance({ x: 0, y: 3 }, { x: 10, y: 3 }, 0, 0, 10, 0)).toBe(3);
    expect(segmentToSegmentDistance({ x: 5, y: 4 }, { x: 5, y: 4 }, 0, 0, 10, 0)).toBe(4);
    expect(segmentToSegmentDistance({ x: 20, y: 0 }, { x: 30, y: 0 }, 0, 0, 10, 0)).toBe(10);
  });

  it("a fast swipe whose two samples both miss still hits the thin line it crossed", () => {
    const thin = stroke("s", [[0, 100], [400, 100]], 1);
    const before = { x: 200, y: 40 };
    const after = { x: 200, y: 160 };
    expect(hitTestInkShape(thin, before, 4)).toBe(false);
    expect(hitTestInkShape(thin, after, 4)).toBe(false);
    expect(hitTestInkSegment(thin, before, after, 4)).toBe(true);
    expect(hitTestInkSegment(thin, { x: 500, y: 40 }, { x: 500, y: 160 }, 4)).toBe(false);
  });

  it("un-rotates the probe into the shape's own frame", () => {
    // 200x20 bar turned 90° around (100, 10): it now stands from y=-90 to y=110 at x≈90..110.
    const bar = rect("r", 0, 0, 200, 20, { rotation: Math.PI / 2 });
    expect(hitTestInkShape(bar, { x: 90, y: -50 }, 2)).toBe(true);
    // The unrotated top edge (y=0, x=20) is empty canvas after the turn.
    expect(hitTestInkShape(bar, { x: 20, y: 0 }, 2)).toBe(false);
    // A swipe across the turned bar's long side.
    expect(hitTestInkSegment(bar, { x: 60, y: -50 }, { x: 140, y: -50 }, 2)).toBe(true);
  });

  it("follows a curved arrow's bow, not its chord or bounding box", () => {
    const curved: RigShape = { ...line("c", 0, 0, 200, 0, "arrow"), curve: { x: 100, y: 100 }, routing: "curved" };
    // The quadratic peaks at y = 50 halfway along.
    expect(hitTestInkShape(curved, { x: 100, y: 50 }, 3)).toBe(true);
    expect(hitTestInkShape(curved, { x: 100, y: 0 }, 3)).toBe(false);
    expect(hitTestInkShape(curved, { x: 100, y: 25 }, 3)).toBe(false);
    expect(hitTestInkSegment(curved, { x: 100, y: 20 }, { x: 100, y: 80 }, 3)).toBe(true);
  });

  it("follows an elbow arrow's three legs, not the empty corner of its box", () => {
    const elbow: RigShape = { ...line("e", 0, 0, 200, 100, "arrow"), routing: "elbow" };
    expect(hitTestInkShape(elbow, { x: 100, y: 50 }, 2)).toBe(true);
    expect(hitTestInkShape(elbow, { x: 50, y: 0 }, 2)).toBe(true);
    expect(hitTestInkShape(elbow, { x: 150, y: 100 }, 2)).toBe(true);
    // Straight-chord territory: the diagonal from (0,0) to (200,100) passes (40, 20); the elbow does not.
    expect(hitTestInkShape(elbow, { x: 40, y: 20 }, 2)).toBe(false);
    expect(hitTestInkSegment(elbow, { x: 20, y: 20 }, { x: 80, y: 80 }, 2)).toBe(false);
    expect(hitTestInkSegment(elbow, { x: 60, y: 50 }, { x: 140, y: 50 }, 2)).toBe(true);
  });

  it("samples an ellipse outline along a long swipe and spares a pass through its empty middle", () => {
    const ring = ellipse("o", 0, 0, 200, 100);
    expect(hitTestInkSegment(ring, { x: -50, y: 50 }, { x: 60, y: 50 }, 2)).toBe(true);
    expect(hitTestInkSegment(ring, { x: 60, y: 50 }, { x: 140, y: 50 }, 2)).toBe(false);
    expect(hitTestInkSegment(ellipse("f", 0, 0, 200, 100, { fillStyle: "solid" }), { x: 60, y: 50 }, { x: 140, y: 50 }, 2)).toBe(true);
  });

  it("text counts anywhere a swipe crosses its box", () => {
    const label = text("t", 0, 20, "hello", 20);
    expect(hitTestInkSegment(label, { x: 20, y: -40 }, { x: 20, y: 60 }, 0)).toBe(true);
    expect(hitTestInkSegment(label, { x: 200, y: -40 }, { x: 200, y: 60 }, 0)).toBe(false);
  });
});
