import { describe, expect, it } from "vitest";
import { agentCaller, cid, DEFAULT_FRAME, makeCard, makeMark } from "../../test/fakes.ts";
import type { AgentPrimitive, CanvasShape } from "./canvas-shapes.ts";
import type { Bounds } from "./geo.ts";
import {
  autoCardOrigin,
  grownBounds,
  OPPOSITE_SIDE,
  placeBeside,
  placementObstacles,
  refBounds,
  SIDE_PORT,
  unionBounds,
} from "./placement.ts";
import { NOTE_BOX } from "./board-values.ts";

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

const rect: CanvasShape = { id: "s1", kind: "rect", seed: 1, x1: 10, y1: 20, x2: 40, y2: 60 };
const line: CanvasShape = { id: "l1", kind: "line", seed: 1, x1: 0, y1: 0, x2: 500, y2: 500 };
const arrow: CanvasShape = { id: "a1", kind: "arrow", seed: 1, x1: 0, y1: 0, x2: 400, y2: 400 };
const text: CanvasShape = { id: "t1", kind: "text", seed: 1, x: 0, y: 16, text: "ab", size: 16 };

const scene = {
  cards: [makeCard("a"), makeCard("b", { frame: { ...DEFAULT_FRAME, x: 1000, y: 100, w: 200, h: 100 } })],
  edges: [
    { from: cid("a"), to: cid("b") },
    { from: cid("a"), to: cid("gone") },
  ],
  canvasShapes: [rect, line, arrow, text],
  canvasFrames: [{ id: "f1", name: "Group", x: 5, y: 6, w: 7, h: 8 }],
  agentPrimitives: [primitive],
  marks: [],
};

describe("domain/placement refBounds", () => {
  it("resolves the bounds of every object kind", () => {
    expect(refBounds(scene, { kind: "card", id: "b" })).toEqual({ x: 1000, y: 100, w: 200, h: 100 });
    expect(refBounds(scene, { kind: "frame", id: "f1" })).toEqual({ x: 5, y: 6, w: 7, h: 8 });
    expect(refBounds(scene, { kind: "shape", id: "s1" })).toEqual({ x: 10, y: 20, w: 30, h: 40 });
    expect(refBounds(scene, { kind: "primitive", id: "p1" })).toEqual({ x: -40, y: 0, w: 40, h: 20 });
    expect(refBounds(scene, { kind: "edge", id: "a->b" })).toEqual({ x: 320, y: 150, w: 780, h: 90 });
  });

  it("returns null for anything the board does not hold", () => {
    for (const kind of ["card", "frame", "shape", "primitive", "edge"] as const) {
      expect(refBounds(scene, { kind, id: "ghost" })).toBeNull();
    }
    expect(refBounds(scene, { kind: "edge", id: "a->gone" })).toBeNull();
    expect(
      refBounds({ ...scene, edges: [{ from: cid("gone"), to: cid("b") }] }, { kind: "edge", id: "gone->b" }),
    ).toBeNull();
  });
});

describe("domain/placement boxes", () => {
  it("unions and grows boxes", () => {
    expect(unionBounds([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(
      unionBounds([
        { x: 10, y: 20, w: 5, h: 5 },
        { x: -5, y: 30, w: 50, h: 10 },
      ]),
    ).toEqual({ x: -5, y: 20, w: 50, h: 20 });
    expect(grownBounds({ x: 10, y: 20, w: 30, h: 40 }, 5)).toEqual({ x: 5, y: 15, w: 40, h: 50 });
  });

  it("lists cards, closed and text shapes, and open notes as obstacles", () => {
    const board = {
      ...scene,
      marks: [
        makeMark("m1", { anchor: { x: 1, y: 2 } }),
        makeMark("m2", { anchor: { x: 3, y: 4 }, noteSize: { w: 300, h: 200 } }),
        makeMark("m3", { status: "resolved" }),
      ],
    };
    expect(placementObstacles(board)).toEqual([
      { x: 0, y: 0, w: 640, h: 480, zIndex: 0 },
      { x: 1000, y: 100, w: 200, h: 100, zIndex: 0 },
      { x: 10, y: 20, w: 30, h: 40 },
      { x: 0, y: 0, w: 16, h: 20 },
      { x: 1, y: 2, ...NOTE_BOX },
      { x: 3, y: 4, w: 300, h: 200 },
    ]);
    expect(NOTE_BOX).toEqual({ w: 208, h: 72 });
  });
});

describe("domain/placement placeBeside", () => {
  const target = { x: 0, y: 0, w: 100, h: 50 };
  const size = { w: 20, h: 10 };
  const right = { x: 164, y: 20, w: 20, h: 10 };
  const bottom = { x: 40, y: 114, w: 20, h: 10 };
  const left = { x: -84, y: 20, w: 20, h: 10 };
  const top = { x: 40, y: -74, w: 20, h: 10 };

  it("centers the box one gap out on the requested side", () => {
    expect(placeBeside(target, size, [], "right")).toEqual({ side: "right", box: right });
    expect(placeBeside(target, size, [], "bottom")).toEqual({ side: "bottom", box: bottom });
    expect(placeBeside(target, size, [], "left")).toEqual({ side: "left", box: left });
    expect(placeBeside(target, size, [], "top")).toEqual({ side: "top", box: top });
  });

  it("auto-picks the first clear side in reading order", () => {
    expect(placeBeside(target, size, [])).toEqual({ side: "right", box: right });
    expect(placeBeside(target, size, [right])).toEqual({ side: "bottom", box: bottom });
    expect(placeBeside(target, size, [right, bottom])).toEqual({ side: "left", box: left });
    expect(placeBeside(target, size, [right, bottom, left])).toEqual({ side: "top", box: top });
  });

  it("treats obstacles that only touch an edge as clear", () => {
    const touching = [
      { x: 154, y: 20, w: 10, h: 10 },
      { x: 184, y: 20, w: 10, h: 10 },
      { x: 164, y: 10, w: 20, h: 10 },
      { x: 164, y: 30, w: 20, h: 10 },
    ];
    expect(placeBeside(target, size, touching)).toEqual({ side: "right", box: right });
  });

  it("pushes outward one gap per blocked attempt, up to twelve gaps", () => {
    expect(placeBeside(target, size, [right], "right").box).toEqual({ ...right, x: 228 });
    const wall = { x: 100, y: 0, w: 760, h: 50 };
    expect(placeBeside(target, size, [wall], "right").box).toEqual({ ...right, x: 868 });
  });

  it("falls back to one gap out on the requested side, or the right, when nothing is clear", () => {
    const everything = { x: -5000, y: -5000, w: 10000, h: 10000 };
    expect(placeBeside(target, size, [everything])).toEqual({ side: "right", box: right });
    expect(placeBeside(target, size, [everything], "top")).toEqual({ side: "top", box: top });
  });

  it("names the facing ports", () => {
    expect(SIDE_PORT).toEqual({ top: "n", right: "e", bottom: "s", left: "w" });
    expect(OPPOSITE_SIDE).toEqual({ top: "bottom", right: "left", bottom: "top", left: "right" });
  });
});

describe("domain/placement autoCardOrigin", () => {
  const size = { w: 100, h: 50 };
  it("puts the first card at the origin and a parentless card at the end of the top row", () => {
    expect(autoCardOrigin([], null, size)).toEqual({ x: 0, y: 0 });
    const frames = [
      { x: 0, y: 40, w: 100, h: 50 },
      { x: 300, y: 10, w: 200, h: 50 },
    ];
    expect(autoCardOrigin(frames, null, size)).toEqual({ x: 620, y: 10 });
  });

  it("fans children out in one column right of the parent, below earlier siblings", () => {
    const parent = { x: 0, y: 0, w: 100, h: 50 };
    const first = autoCardOrigin([parent], parent, size);
    expect(first).toEqual({ x: 220, y: 0 });
    const second = autoCardOrigin([parent, { ...first, ...size }], parent, { w: 100, h: 80 });
    expect(second).toEqual({ x: 220, y: 170 });
  });

  it("starts a new column when one is full: right of the parent, then left, then further right", () => {
    const parent = { x: 0, y: 0, w: 640, h: 400 };
    const card = { w: 640, h: 880 };
    const frames = [parent];
    for (let i = 0; i < 7; i += 1) frames.push({ ...card, ...autoCardOrigin(frames, parent, card) });
    expect(frames.slice(1).map(({ x, y }) => [x, y])).toEqual([
      [760, 0],
      [760, 1000],
      [-760, 0],
      [-760, 1000],
      [1520, 0],
      [1520, 1000],
      [2280, 0],
    ]);
  });

  it("grows a branch away from its grandparent, even past a full column", () => {
    const parent = { x: 0, y: 0, ...size };
    const full = { y: 0, w: 100, h: 1900 };
    const place = (grandparentX: number, frames: ReadonlyArray<Bounds> = []) =>
      autoCardOrigin([parent, ...frames], parent, size, { ...parent, x: grandparentX });
    expect(place(-220)).toEqual({ x: 220, y: 0 });
    expect(place(-220, [{ ...full, x: 220 }])).toEqual({ x: 440, y: 0 });
    expect(place(0, [{ ...full, x: 220 }])).toEqual({ x: 440, y: 0 });
    expect(place(220)).toEqual({ x: -220, y: 0 });
    expect(place(220, [{ ...full, x: -220 }])).toEqual({ x: -440, y: 0 });
    const wall = { ...full, x: -1e100, w: 2e100 };
    expect(place(-220, [wall])).toEqual({ x: 220, y: 2020 });
    expect(place(220, [wall])).toEqual({ x: -220, y: 2020 });
  });

  it("fills a column to exactly its limit and gives a taller child a column of its own", () => {
    const parent = { x: 0, y: 0, ...size };
    const above = { x: 220, y: 0, w: 100, h: 800 };
    expect(autoCardOrigin([parent, above], parent, { w: 100, h: 1000 })).toEqual({ x: 220, y: 920 });
    expect(autoCardOrigin([parent, above], parent, { w: 100, h: 1001 })).toEqual({ x: -220, y: 0 });
    expect(autoCardOrigin([parent], parent, { w: 100, h: 3000 })).toEqual({ x: 220, y: 0 });
    expect(autoCardOrigin([parent, above], parent, { w: 100, h: 3000 })).toEqual({ x: -220, y: 0 });
  });

  it("goes below frames that fill every column", () => {
    const parent = { x: 0, y: 0, ...size };
    const wall = { x: -1e100, y: 0, w: 2e100, h: 2000 };
    expect(autoCardOrigin([parent, wall], parent, { w: 100, h: 50 })).toEqual({ x: 220, y: 2120 });
  });

  it("clears fractional ink in any order and takes the first gap with exactly one gutter on each side", () => {
    const parent = { x: 0, y: 0, ...size };
    const ink = { x: 230, y: 0.2, w: 10, h: 400.1 };
    const lower = { ...ink, y: 690.3 };
    const right = { ...ink, x: 440, y: 500 };
    const frames = [lower, right, parent, ink];
    expect(autoCardOrigin(frames, parent, size).y).toBeCloseTo(520.3);
  });

  it("ignores drawings beyond the child column or well below the open slot", () => {
    const parent = { x: 0, y: 0, ...size };
    const right = { ...parent, x: 600 };
    const below = { ...parent, x: 220, y: 400 };
    expect(autoCardOrigin([parent, right, below], parent, size)).toEqual({ x: 220, y: 0 });
  });
});
