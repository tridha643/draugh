import { expect, it } from "vitest";
import { GEO_KINDS, type GeoKind } from "./geo.ts";
import { OUTLINES, portReach } from "./shape-outlines.ts";

const directions = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => ({ x, y }))).filter(({ x, y }) => x || y);

it.each(GEO_KINDS)("fits %s to its bounds and attaches all eight ports to its outline", (kind: GeoKind) => {
  const points = OUTLINES[kind];
  for (const axis of [0, 1] as const) {
    const values = points.map((p) => p[axis]);
    expect([Math.min(...values), Math.max(...values)]).toEqual([0, 100]);
  }
  for (const dir of directions) {
    const reach = portReach(kind, dir);
    expect(reach).toBeGreaterThan(0);
    const x = 50 + dir.x * 50 * reach;
    const y = 50 + dir.y * 50 * reach;
    const gaps = points.map(([ax, ay], i) => {
      const [bx, by] = points.at(i - 1)!;
      return Math.hypot(ax - x, ay - y) + Math.hypot(bx - x, by - y) - Math.hypot(ax - bx, ay - by);
    });
    expect(Math.min(...gaps)).toBeCloseTo(0, 10);
  }
});

it("points block arrows and parallelograms in their named directions", () => {
  expect(OUTLINES["arrow-up"][3]).toEqual([50, 0]);
  expect(OUTLINES["arrow-left"][3]).toEqual([0, 50]);
  expect(OUTLINES["arrow-down"][3]).toEqual([50, 100]);
  expect(OUTLINES["arrow-right"][3]).toEqual([100, 50]);
  expect(OUTLINES["rhombus-2"][0]).toEqual([76, 0]);
  expect(portReach("triangle", { x: 1, y: 0 })).toBe(0.5);
});

it("uses the diamond tips for cardinal ports and side midpoints for diagonal ports", () => {
  expect(portReach("diamond", { x: 1, y: 0 })).toBe(1);
  expect(portReach("diamond", { x: 1, y: 1 })).toBe(0.5);
});
