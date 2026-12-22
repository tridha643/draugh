import { describe, expect, it } from "vitest";
import { cid } from "../../test/fakes.ts";
import type { CanvasFrame, CanvasShape } from "./board.ts";
import {
  connectorWarnings,
  boundsTouch,
  followBindings,
  frameContents,
  freshId,
  shapeBounds,
  shapeSeed,
} from "./canvas.ts";

/** Rounds every number to 6 places so rotated geometry compares exactly. */
const rounded = (value: unknown): unknown => {
  if (typeof value === "number") return Math.round(value * 1e6) / 1e6 + 0;
  if (Array.isArray(value)) return value.map(rounded);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rounded(v)]));
  }
  return value;
};

const rough = (
  id: string,
  kind: "rect" | "diamond" | "ellipse" | "line" | "arrow",
  [x1, y1, x2, y2]: readonly [number, number, number, number],
  extra: Partial<Extract<CanvasShape, { x1: number }>> = {},
): CanvasShape => ({ id, seed: 1, kind, x1, y1, x2, y2, ...extra });

const card = (id: string, x: number, y: number, w: number, h: number) => ({
  id: cid(id),
  frame: { x, y, w, h, zIndex: 0 },
});

describe("domain/canvas shapeBounds", () => {
  it("spans stroke points, with an empty stroke at the origin", () => {
    const points = [
      [1, 5, 0.5],
      [4, 2, 0.5],
      [3, 9, 1],
    ] as const;
    expect(shapeBounds({ id: "s", seed: 1, kind: "stroke", points, size: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 7 });
    expect(shapeBounds({ id: "s", seed: 1, kind: "stroke", points: [], size: 4 })).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it("boxes text above its baseline by its longest line", () => {
    const text: CanvasShape = { id: "t", seed: 1, kind: "text", x: 10, y: 50, text: "ab\nabcd", size: 20 };
    expect(shapeBounds(text)).toEqual({ x: 10, y: 30, w: 40, h: 50 });
    expect(shapeBounds({ ...text, fontFamily: "excalidraw" }).w).toBe(40);
    expect(shapeBounds({ ...text, fontFamily: "sans" }).w).toBe(40);
    expect(shapeBounds({ ...text, fontFamily: "mono" }).w).toBe(48);
    expect(shapeBounds({ ...text, fontFamily: "tldraw" }).w).toBe(44);
  });

  it("normalizes a box drawn in any direction", () => {
    expect(shapeBounds(rough("r", "rect", [10, 40, 0, 20]))).toEqual({ x: 0, y: 20, w: 10, h: 20 });
  });

  it("includes a curve's bulge only when the line is curved", () => {
    const curve = { x: 50, y: 50 };
    const span = [0, 0, 100, 0] as const;
    expect(shapeBounds(rough("l", "line", span, { curve }))).toEqual({ x: 0, y: 0, w: 100, h: 25 });
    expect(shapeBounds(rough("l", "line", span, { curve, routing: "curved" }))).toEqual({ x: 0, y: 0, w: 100, h: 25 });
    expect(shapeBounds(rough("l", "line", span, { curve, routing: "straight" }))).toEqual({ x: 0, y: 0, w: 100, h: 0 });
    expect(shapeBounds(rough("l", "line", span, { curve, routing: "elbow" }))).toEqual({ x: 0, y: 0, w: 100, h: 0 });
  });

  it("finds a curve's interior extreme from both ends and the control", () => {
    const line = rough("l", "line", [0, 10, 100, 30], { curve: { x: 50, y: 70 } });
    expect(rounded(shapeBounds(line))).toEqual({ x: 0, y: 10, w: 100, h: 36 });
  });

  it("clamps the extreme of a curve whose control sits inside its chord", () => {
    expect(shapeBounds(rough("l", "line", [0, 0, 30, 0], { curve: { x: 10, y: 0 } }))).toEqual({
      x: 0,
      y: 0,
      w: 30,
      h: 0,
    });
    expect(shapeBounds(rough("l", "line", [30, 0, 0, 0], { curve: { x: 10, y: 0 } }))).toEqual({
      x: 0,
      y: 0,
      w: 30,
      h: 0,
    });
  });
});

describe("domain/canvas followBindings", () => {
  const cards = [card("a", 0, 0, 100, 50)];
  const frames: ReadonlyArray<CanvasFrame> = [{ id: "f", name: "Group", x: 0, y: 0, w: 400, h: 200 }];

  it("lands each bound end on its card, frame, or shape port", () => {
    const anchors = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
    const ink = anchors.map((anchor) =>
      rough(anchor, "arrow", [0, 0, 1, 1], { startBinding: { targetKind: "card", targetId: "a", anchor } }),
    );
    const ends = followBindings({ cards, frames, ink }).map((s) => ("x1" in s ? [s.x1, s.y1, s.x2, s.y2] : []));
    expect(ends).toEqual([
      [50, 0, 1, 1],
      [100, 0, 1, 1],
      [100, 25, 1, 1],
      [100, 50, 1, 1],
      [50, 50, 1, 1],
      [0, 50, 1, 1],
      [0, 25, 1, 1],
      [0, 0, 1, 1],
    ]);
    const toFrame = rough("x", "arrow", [0, 0, 1, 1], {
      endBinding: { targetKind: "frame", targetId: "f", anchor: "s" },
    });
    expect(followBindings({ cards, frames, ink: [toFrame] })).toEqual([{ ...toFrame, x1: 0, y1: 0, x2: 200, y2: 200 }]);
  });

  it("snaps arrows to non-empty textboxes (honoring rotation) and ignores blank textboxes", () => {
    const label: CanvasShape = { id: "txt", seed: 1, kind: "text", x: 0, y: 20, text: "abcd", size: 20 };
    const turned: CanvasShape = {
      id: "rot",
      seed: 1,
      kind: "text",
      x: 0,
      y: 20,
      text: "abcd",
      size: 20,
      rotation: Math.PI / 2,
    };
    const blank: CanvasShape = { id: "blank", seed: 1, kind: "text", x: 0, y: 20, text: "   ", size: 20 };
    const toLabel = rough("a1", "arrow", [0, 0, 1, 1], {
      endBinding: { targetKind: "shape", targetId: "txt", anchor: "ne" },
    });
    const toTurned = rough("a2", "arrow", [0, 0, 1, 1], {
      endBinding: { targetKind: "shape", targetId: "rot", anchor: "e" },
    });
    const toBlank = rough("a3", "arrow", [0, 0, 9, 9], {
      endBinding: { targetKind: "shape", targetId: "blank", anchor: "e" },
    });
    const res = followBindings({
      cards: [],
      frames: [],
      ink: [label, turned, blank, toLabel, toTurned, toBlank],
    }).slice(3);
    expect(rounded(res)).toMatchObject([
      { x2: 40, y2: 0 },
      { x2: 20, y2: 32.5 },
      { x2: 9, y2: 9 },
    ]);
    expect(res[2]).not.toHaveProperty("endBinding");
  });

  it("keeps side ports on the box edge for every outline", () => {
    const ellipse = rough("e", "ellipse", [0, 0, 100, 60]);
    const bind = (anchor: "n" | "e" | "s" | "w") =>
      rough(anchor, "line", [0, 0, 1, 1], { endBinding: { targetKind: "shape", targetId: "e", anchor } });
    const ends = followBindings({ cards, frames, ink: [ellipse, bind("n"), bind("e"), bind("s"), bind("w")] })
      .slice(1)
      .map((s) => ("x2" in s ? [s.x2, s.y2] : []));
    expect(ends).toEqual([
      [50, 0],
      [100, 30],
      [50, 60],
      [0, 30],
    ]);
  });

  it("puts diagonal ports on the outline of ellipses and diamonds, honoring rotation", () => {
    const ellipse = rough("e", "ellipse", [0, 0, 100, 100]);
    const diamond = rough("d", "diamond", [0, 0, 100, 100]);
    const turned = rough("t", "rect", [0, 0, 100, 100], { rotation: Math.PI / 2 });
    const tilted = rough("q", "rect", [0, 0, 100, 100], { rotation: Math.PI / 4 });
    const bind = (targetId: string, anchor: "ne" | "sw" | "e" | "n") =>
      rough(`to-${targetId}`, "line", [0, 0, 1, 1], { endBinding: { targetKind: "shape", targetId, anchor } });
    const ink = [
      ellipse,
      diamond,
      turned,
      tilted,
      bind("e", "ne"),
      bind("d", "sw"),
      bind("t", "e"),
      bind("t", "n"),
      bind("q", "e"),
      bind("q", "n"),
    ];
    const out = rounded(followBindings({ cards, frames, ink }).slice(4));
    const half = Math.round(50 * Math.SQRT1_2 * 1e6) / 1e6;
    expect(out).toMatchObject([
      { x2: 50 + half, y2: Math.round((50 - 50 * Math.SQRT1_2) * 1e6) / 1e6 },
      { x2: 25, y2: 75 },
      { x2: 50, y2: 100 },
      { x2: 100, y2: 50 },
      { x2: 50 + half, y2: 50 + half },
      { x2: 50 + half, y2: Math.round((50 - 50 * Math.SQRT1_2) * 1e6) / 1e6 },
    ]);
  });

  it("drops bindings to missing targets and leaves unbound shapes alone", () => {
    const loose = rough("l", "line", [1, 2, 3, 4]);
    const boxed = rough("r", "rect", [0, 0, 5, 5], {
      startBinding: { targetKind: "card", targetId: "a", anchor: "n" },
    });
    const orphan = rough("o", "arrow", [1, 2, 3, 4], {
      startBinding: { targetKind: "card", targetId: "gone", anchor: "n" },
      endBinding: { targetKind: "shape", targetId: "l", anchor: "e" },
    });
    const [a, b, c] = followBindings({ cards, frames, ink: [loose, boxed, orphan] });
    expect(a).toBe(loose);
    expect(b).toBe(boxed);
    expect(c).toEqual(rough("o", "arrow", [1, 2, 3, 4]));
  });

  it("carries a curve by the mean endpoint motion", () => {
    const line = rough("c", "arrow", [0, 0, 10, 10], {
      curve: { x: 10, y: 10 },
      startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
    });
    expect(followBindings({ cards, frames, ink: [line] })).toEqual([
      { ...line, x1: 100, y1: 25, curve: { x: 60, y: 22.5 } },
    ]);
  });

  it("bakes a bound line's rotation into its endpoints and curve first", () => {
    const line = rough("r", "arrow", [0, 0, 100, 0], {
      curve: { x: 50, y: 20 },
      rotation: Math.PI,
      endBinding: { targetKind: "card", targetId: "a", anchor: "e" },
    });
    expect(rounded(followBindings({ cards, frames, ink: [line] }))).toEqual([
      { ...line, x1: 100, y1: 10, x2: 100, y2: 25, curve: { x: 100, y: -2.5 }, rotation: 0 },
    ]);
  });
});

describe("domain/canvas frameContents", () => {
  const frame: CanvasFrame = { id: "f", name: "Group", x: 0, y: 0, w: 100, h: 100 };

  it("lists cards and shapes centered inside the frame, edges included", () => {
    const cards = [
      card("top-left", -50, -50, 100, 100),
      card("bottom-right", 90, 90, 20, 20),
      card("right", 91, 40, 20, 20),
      card("above", 40, -11, 20, 20),
      card("below", 40, 91, 20, 20),
      card("left", -11, 40, 20, 20),
    ];
    const ink = [rough("in", "rect", [10, 10, 20, 20]), rough("out", "rect", [200, 200, 220, 220])];
    const bounded = ink.map((s) => ({ id: s.id, bounds: shapeBounds(s) }));
    expect(frameContents([frame], cards, bounded)).toEqual([
      { ...frame, cardIds: ["top-left", "bottom-right"], shapeIds: ["in"] },
    ]);
  });
});

describe("domain/canvas ids", () => {
  it("derives a stable non-zero seed from a shape id", () => {
    expect([shapeSeed(""), shapeSeed("a"), shapeSeed("sh-1")]).toEqual([1083068131, 1913001111, 972404501]);
  });

  it("finds the first free numbered id past the taken count", () => {
    expect(freshId("sh-", new Set())).toBe("sh-1");
    expect(freshId("sh-", new Set(["sh-1", "sh-3"]))).toBe("sh-4");
  });
});

it("tracks interior knots through rotated and translated bindings", () => {
  const line = rough("a", "arrow", [0, 0, 100, 0], {
    rotation: Math.PI,
    waypoints: [{ x: 20, y: 40 }],
    startBinding: { targetKind: "frame", targetId: "f", anchor: "e" },
  });
  expect(shapeBounds(line)).toEqual({ x: 0, y: 0, w: 100, h: 40 });
  const frames = [{ id: "f", name: "Frame", x: 120, y: 50, w: 20, h: 20 }];
  expect(rounded(followBindings({ cards: [], frames, ink: [line] }))).toMatchObject([
    { x1: 140, y1: 60, x2: 0, y2: 40, waypoints: [{ x: 100, y: 10 }] },
  ]);
  expect(shapeBounds(rough("b", "rect", [1, 1, 2, 2], { waypoints: [{ x: 90, y: 99 }] }))).toEqual({
    x: 1,
    y: 1,
    w: 1,
    h: 1,
  });
});

it("includes every boundary and excludes boxes beyond each edge", () => {
  const b = { x: 10, y: 12, w: 3, h: 5 };
  for (const x of [7, 13]) for (const y of [7, 17]) expect(boundsTouch(b, { ...b, x, y })).toBe(true);
  for (const x of [6, 14]) expect(boundsTouch(b, { ...b, x })).toBe(false);
  for (const y of [6, 18]) expect(boundsTouch(b, { ...b, y })).toBe(false);
});

it("ignores stale and single-ended bindings in connector diagnostics", () => {
  const startBinding = { targetKind: "card", targetId: "a", anchor: "e" } as const;
  const endBinding = { ...startBinding, targetId: "b" };
  const link = rough("link", "arrow", [0, 0, 10, 10], { startBinding, endBinding });
  const loose = rough("loose", "line", [0, 0, 10, 10], { startBinding });
  for (const id of ["a", "b"]) {
    expect(connectorWarnings({ cards: [card(id, 0, 0, 10, 10)], frames: [], ink: [] }, [link, loose])).toEqual([]);
  }
});
