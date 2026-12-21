import { describe, expect, it } from "vitest";
import type { InkShape } from "../types";
import { createInkPathCache, inkPathKey, inkPathOrigin, localizeInkShape } from "./inkPathCache";
import { translateShape } from "./rigging";

const rect = (over: Partial<Extract<InkShape, { x1: number }>> = {}): InkShape => ({ id: "r1", seed: 7, kind: "rect", x1: 0, y1: 0, x2: 40, y2: 20, ...over });
const strokeShape = (over: Partial<Extract<InkShape, { kind: "stroke" }>> = {}): Extract<InkShape, { kind: "stroke" }> => ({
  id: "s1",
  seed: 1,
  kind: "stroke",
  size: 4,
  points: [
    [10, 20, 0.5],
    [14.25, 24.75, 0.8],
    [22.5, 19.125, 0.3],
  ],
  ...over,
});
const arrowShape = (over: Partial<Extract<InkShape, { x1: number }>> = {}): Extract<InkShape, { x1: number }> => ({
  id: "a1",
  seed: 5,
  kind: "arrow",
  x1: 12,
  y1: 24,
  x2: 192,
  y2: 114,
  routing: "curved",
  curve: { x: 102, y: -6 },
  ...over,
});

describe("inkPathKey", () => {
  it("ignores identity, ownership, paint and rotation", () => {
    const base = inkPathKey(rect());
    expect(inkPathKey(rect({ id: "r2", markId: "m1", cardId: "c1", color: "#2f3cff", opacity: 0.5, rotation: 1 }))).toBe(base);
    const bound = rect({ startBinding: { targetKind: "card", targetId: "c1", anchor: "n" }, endBinding: { targetKind: "card", targetId: "c2", anchor: "s" } });
    expect(inkPathKey(bound)).toBe(base);
  });

  it("does not depend on field order", () => {
    const shuffled: InkShape = { y2: 20, x2: 40, kind: "rect", y1: 0, x1: 0, seed: 7, id: "r1" };
    expect(inkPathKey(shuffled)).toBe(inkPathKey(rect()));
  });

  it("stays invariant under pure translation across strokes, closed shapes, and routed lines", () => {
    const shapes: InkShape[] = [
      strokeShape(),
      strokeShape({ highlighter: true }),
      rect({ x1: 110, y1: 120, x2: 10, y2: 20, kind: "triangle", fillStyle: "hachure" }),
      rect({ x1: 15, y1: 25, x2: 95, y2: 75, kind: "ellipse", fillStyle: "cross-hatch" }),
      arrowShape(),
      arrowShape({
        curve: undefined,
        routing: "curved",
        spline: "cubic",
        waypoints: [
          { x: 52, y: 84 },
          { x: 132, y: 14 },
        ],
        arrowheadStart: "dot",
        arrowheadEnd: "triangle",
      }),
      arrowShape({ curve: undefined, routing: "elbow", strokeStyle: "dashed" }),
    ];
    for (const shape of shapes) {
      const baseKey = inkPathKey(shape);
      let moved = shape;
      for (const [dx, dy] of [
        [10, 0],
        [-1.37, 7.13],
        [340, -125],
      ] as const) {
        moved = translateShape(moved, dx, dy);
        expect(inkPathKey(moved)).toBe(baseKey);
      }
    }
    // Reversed closed-shape corners share the same local box and key.
    expect(inkPathKey(rect({ x1: 140, y1: 120, x2: 100, y2: 100 }))).toBe(inkPathKey(rect()));
  });

  it("changes with every field that shapes the path", () => {
    const base = inkPathKey(rect());
    const variants = [
      rect({ x2: 41 }),
      rect({ seed: 8 }),
      rect({ strokeWidth: 7 }),
      rect({ fillStyle: "cross-hatch" }),
      rect({ kind: "ellipse" }),
      rect({ kind: "arrow", routing: "elbow" }),
      rect({ kind: "arrow", curve: { x: 10, y: 30 } }),
      rect({ kind: "arrow", strokeStyle: "smooth" }),
    ];
    for (const v of variants) expect(inkPathKey(v)).not.toBe(base);
    const stroke: InkShape = { id: "s", seed: 1, kind: "stroke", size: 4, points: [[0, 0, 0.5], [4, 4, 0.5]] };
    expect(inkPathKey({ ...stroke, points: [[0, 0, 0.5], [4, 5, 0.5]] })).not.toBe(inkPathKey(stroke));
    expect(inkPathKey({ ...stroke, points: [[0, 0, 0.5], [4, 4, 0.8]] })).not.toBe(inkPathKey(stroke));
    expect(inkPathKey({ ...stroke, size: 6 })).not.toBe(inkPathKey(stroke));
    expect(inkPathKey({ ...stroke, highlighter: true })).not.toBe(inkPathKey(stroke));
    // Reversing an arrow changes its local vector and key.
    const arrow = arrowShape({ curve: undefined, routing: "straight" });
    expect(inkPathKey({ ...arrow, x1: arrow.x2, y1: arrow.y2, x2: arrow.x1, y2: arrow.y1 })).not.toBe(inkPathKey(arrow));
    expect(inkPathKey({ ...arrow, arrowheadEnd: "diamond" })).not.toBe(inkPathKey(arrow));
  });

  it("keeps extreme-coordinate shapes out of local normalization so oversized guards stay distinct", () => {
    const normal = rect({ x1: 0, y1: 0, x2: 80, y2: 64, fillStyle: "pattern" });
    const extreme = rect({ x1: 0, y1: 1e17, x2: 80, y2: 1e17 + 64, fillStyle: "pattern" });
    expect(inkPathOrigin(extreme)).toEqual({ x: 0, y: 0 });
    expect(localizeInkShape(extreme)).toBe(extreme);
    expect(inkPathKey(extreme)).not.toBe(inkPathKey(normal));
    const emptyStroke = strokeShape({ points: [] });
    expect(inkPathOrigin(emptyStroke)).toEqual({ x: 0, y: 0 });
    expect(localizeInkShape(emptyStroke)).toBe(emptyStroke);
  });
});

describe("inkPathOrigin & localizeInkShape", () => {
  it("normalizes origins and coordinates per shape kind", () => {
    const s = strokeShape();
    expect(inkPathOrigin(s)).toEqual({ x: 10, y: 20 });
    expect(localizeInkShape(s).points).toEqual([
      [0, 0, 0.5],
      [4.25, 4.75, 0.8],
      [12.5, -0.875, 0.3],
    ]);

    const a = arrowShape({ waypoints: [{ x: 42, y: 54 }] });
    expect(inkPathOrigin(a)).toEqual({ x: 12, y: 24 });
    expect(localizeInkShape(a)).toMatchObject({
      x1: 0,
      y1: 0,
      x2: 180,
      y2: 90,
      curve: { x: 90, y: -30 },
      waypoints: [{ x: 30, y: 30 }],
    });

    const reversedBox = rect({ x1: 110, y1: 120, x2: 10, y2: 20 });
    expect(inkPathOrigin(reversedBox)).toEqual({ x: 10, y: 20 });
    expect(localizeInkShape(reversedBox)).toMatchObject({ x1: 0, y1: 0, x2: 100, y2: 100 });
  });
});

describe("createInkPathCache", () => {
  it("computes once per shape object", () => {
    const cache = createInkPathCache<string>(8);
    let computed = 0;
    const shape = rect();
    const first = cache.get(shape, () => `d${++computed}`);
    expect(cache.get(shape, () => `d${++computed}`)).toBe(first);
    expect(computed).toBe(1);
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, size: 1 });
  });

  it("reuses paths for a rebuilt shape with equal geometry", () => {
    const cache = createInkPathCache<string>(8);
    let computed = 0;
    cache.get(rect(), () => `d${++computed}`);
    expect(cache.get(rect({ color: "#2f3cff" }), () => `d${++computed}`)).toBe("d1");
    expect(cache.get(rect({ x2: 99 }), () => `d${++computed}`)).toBe("d2");
    expect(cache.stats()).toEqual({ hits: 1, misses: 2, size: 2 });
  });

  it("reuses cached paths across repeated multi-shape nudges without growing the cache", () => {
    const cache = createInkPathCache<string>(256);
    let computed = 0;
    let shapes: InkShape[] = [
      ...Array.from({ length: 20 }, (_, i) =>
        strokeShape({
          id: `s${i}`,
          seed: i,
          points: Array.from({ length: 12 }, (_, k) => [i * 40.3 + k * 3.7, i * 20.1 + Math.sin(k) * 8.2, 0.2 + (k % 5) * 0.15]),
        }),
      ),
      ...Array.from({ length: 20 }, (_, i) => rect({ id: `r${i}`, seed: 100 + i, x1: i * 10.5, y1: i * 5.25, x2: i * 10.5 + 40 + i, y2: i * 5.25 + 20 + i })),
      ...Array.from({ length: 10 }, (_, i) => arrowShape({ id: `a${i}`, seed: 200 + i, x1: i * 30.2, y1: i * 15.4, x2: i * 30.2 + 120 + i, y2: i * 15.4 + 60 })),
    ];
    for (const s of shapes) cache.get(s, () => String(++computed));
    expect(computed).toBe(50);

    for (let step = 0; step < 10; step++) {
      shapes = shapes.map((s) => translateShape(s, 10, -1));
      for (const s of shapes) cache.get(s, () => String(++computed));
    }
    expect(computed).toBe(50);
    expect(cache.stats()).toEqual({ hits: 500, misses: 50, size: 50 });
  });

  it("regenerates only the shapes that changed when a board of 50 is rebuilt plus one new stroke", () => {
    const cache = createInkPathCache<string>(256);
    let computed = 0;
    const board = Array.from({ length: 50 }, (_, i) => rect({ id: `r${i}`, seed: i, x2: 40 + i }));
    for (const s of board) cache.get(s, () => String(++computed));
    const refreshed = [...board.map((s) => ({ ...s })), rect({ id: "new", seed: 999 })];
    for (const s of refreshed) cache.get(s, () => String(++computed));
    expect(computed).toBe(51);
  });

  it("evicts the least recently used geometry past capacity", () => {
    const cache = createInkPathCache<string>(2);
    let computed = 0;
    const a = () => rect({ seed: 1 });
    const b = () => rect({ seed: 2 });
    const c = () => rect({ seed: 3 });
    cache.get(a(), () => `a${++computed}`);
    cache.get(b(), () => `b${++computed}`);
    cache.get(a(), () => `a${++computed}`);
    cache.get(c(), () => `c${++computed}`);
    expect(cache.stats().size).toBe(2);
    expect(cache.get(a(), () => `a${++computed}`)).toBe("a1");
    expect(cache.get(b(), () => `b${++computed}`)).toBe("b4");
  });
});
