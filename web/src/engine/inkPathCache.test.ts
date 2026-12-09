import { describe, expect, it } from "vitest";
import type { InkShape } from "../types";
import { createInkPathCache, inkPathKey } from "./inkPathCache";

const rect = (over: Partial<Extract<InkShape, { x1: number }>> = {}): InkShape => ({ id: "r1", seed: 7, kind: "rect", x1: 0, y1: 0, x2: 40, y2: 20, ...over });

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

  it("changes with every field that shapes the path", () => {
    const base = inkPathKey(rect());
    const variants = [
      rect({ x2: 41 }),
      rect({ seed: 8 }),
      rect({ strokeWidth: 7 }),
      rect({ fillStyle: "cross-hatch" }),
      rect({ fill: true }),
      rect({ kind: "ellipse" }),
      rect({ kind: "arrow", routing: "elbow" }),
      rect({ kind: "arrow", curve: { x: 10, y: 30 } }),
      rect({ kind: "arrow", strokeStyle: "smooth" }),
    ];
    for (const v of variants) expect(inkPathKey(v)).not.toBe(base);
    const stroke: InkShape = { id: "s", seed: 1, kind: "stroke", size: 4, points: [[0, 0, 0.5], [4, 4, 0.5]] };
    expect(inkPathKey({ ...stroke, points: [[0, 0, 0.5], [4, 5, 0.5]] })).not.toBe(inkPathKey(stroke));
    expect(inkPathKey({ ...stroke, size: 6 })).not.toBe(inkPathKey(stroke));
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
