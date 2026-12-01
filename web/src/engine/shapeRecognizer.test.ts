import { describe, expect, it } from "vitest";
import { closedFitErrors, recognizeShape } from "./shapeRecognizer";

type P = [number, number, number];

/** Deterministic hand wobble so tests exercise tolerance, not perfect geometry. */
const wobble = (i: number, amp: number): number => Math.sin(i * 1.7) * amp;

function circle(cx: number, cy: number, rx: number, ry: number, n = 64, amp = 1.5): P[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    return [cx + Math.cos(t) * (rx + wobble(i, amp)), cy + Math.sin(t) * (ry + wobble(i + 3, amp)), 0.5];
  });
}

function polyline(corners: [number, number][], perEdge = 16, amp = 1): P[] {
  const out: P[] = [];
  for (let e = 0; e < corners.length - 1; e++) {
    const [ax, ay] = corners[e] ?? [0, 0];
    const [bx, by] = corners[e + 1] ?? [0, 0];
    for (let i = 0; i < perEdge; i++) {
      const t = i / perEdge;
      out.push([ax + (bx - ax) * t + wobble(out.length, amp), ay + (by - ay) * t + wobble(out.length + 5, amp), 0.5]);
    }
  }
  const last = corners[corners.length - 1] ?? [0, 0];
  out.push([last[0], last[1], 0.5]);
  return out;
}

describe("shapeRecognizer", () => {
  it("snaps a wobbly loop to an ellipse spanning its bounds", () => {
    const shape = recognizeShape(circle(200, 100, 80, 50));
    expect(shape?.kind).toBe("ellipse");
    expect(shape?.x1).toBeCloseTo(120, -1);
    expect(shape?.x2).toBeCloseTo(280, -1);
    expect(shape?.y1).toBeCloseTo(50, -1);
  });

  it("snaps a four-corner loop to a rectangle", () => {
    const pts = polyline([
      [0, 0],
      [200, 0],
      [200, 120],
      [0, 120],
      [4, 6],
    ]);
    expect(recognizeShape(pts)).toMatchObject({ kind: "rect", x1: expect.closeTo(0, -1), x2: expect.closeTo(200, -1) });
  });

  it("snaps an axis-vertex loop to a diamond", () => {
    const pts = polyline([
      [100, 0],
      [200, 80],
      [100, 160],
      [0, 80],
      [98, 4],
    ]);
    expect(recognizeShape(pts)?.kind).toBe("diamond");
  });

  it("ranks the norms so each primitive wins its own family", () => {
    const e = closedFitErrors(circle(0, 0, 50, 50, 64, 0));
    expect(e.ellipse).toBeLessThan(e.rect);
    expect(e.ellipse).toBeLessThan(e.diamond);
  });

  it("snaps a nearly straight stroke to a line keeping its direction", () => {
    const pts: P[] = Array.from({ length: 30 }, (_, i) => [300 - i * 10, 50 + wobble(i, 2), 0.5]);
    expect(recognizeShape(pts)).toEqual({ kind: "line", x1: 300, y1: 50, x2: 10, y2: expect.any(Number) });
  });

  it("recognizes a shaft with a head hook as an arrow ending at the tip", () => {
    const shaft: P[] = Array.from({ length: 30 }, (_, i) => [i * 10, wobble(i, 1), 0.5]);
    const hook: P[] = Array.from({ length: 8 }, (_, i) => [290 - i * 6, i * 5, 0.5]);
    const shape = recognizeShape([...shaft, ...hook]);
    expect(shape?.kind).toBe("arrow");
    expect(shape?.x1).toBe(0);
    expect(shape?.x2).toBe(290);
  });

  it("keeps scribbles, dots and tiny strokes as freehand ink", () => {
    const zigzag: P[] = Array.from({ length: 40 }, (_, i) => [i * 6, i % 2 === 0 ? 0 : 60, 0.5]);
    expect(recognizeShape(zigzag)).toBeNull();
    expect(recognizeShape([[0, 0, 0.5], [1, 1, 0.5]])).toBeNull();
    expect(recognizeShape(circle(0, 0, 2, 2))).toBeNull();
    const spiral: P[] = Array.from({ length: 80 }, (_, i) => {
      const t = i / 8;
      return [Math.cos(t) * i * 3, Math.sin(t) * i * 3, 0.5];
    });
    expect(recognizeShape(spiral)).toBeNull();
  });
});
