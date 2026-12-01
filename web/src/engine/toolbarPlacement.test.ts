import { describe, expect, it } from "vitest";
import { BOTTOM_SAFE_PX, placeToolbar } from "./toolbarPlacement";

const viewport = { w: 1200, h: 800 };
const size = { w: 200, h: 40 };

describe("placeToolbar", () => {
  it("centers above the selection with stem clearance", () => {
    expect(placeToolbar({ anchor: { x: 400, y: 300, w: 200, h: 100 }, size, viewport, clearance: 32 })).toEqual({ x: 400, y: 218, below: false });
  });

  it("flips below near the top and clamps clear of the bottom dock", () => {
    expect(placeToolbar({ anchor: { x: 400, y: 20, w: 200, h: 100 }, size, viewport, clearance: 0 })).toEqual({ x: 400, y: 130, below: true });
    const tall = placeToolbar({ anchor: { x: 400, y: 4, w: 200, h: 900 }, size, viewport, clearance: 0 });
    expect(tall.y).toBe(viewport.h - size.h - BOTTOM_SAFE_PX);
  });

  it("clamps horizontally inside the viewport", () => {
    expect(placeToolbar({ anchor: { x: -500, y: 300, w: 100, h: 100 }, size, viewport, clearance: 0 }).x).toBe(8);
    expect(placeToolbar({ anchor: { x: 1190, y: 300, w: 100, h: 100 }, size, viewport, clearance: 0 }).x).toBe(992);
  });

  it("slides left of the minimap, or above it when there is no room on the left", () => {
    const minimap = { x: 1000, y: 560, w: 184, h: 140 };
    const placed = placeToolbar({ anchor: { x: 1000, y: 600, w: 180, h: 100 }, size, viewport, clearance: 0, avoid: [minimap] });
    expect(placed).toEqual({ x: 790, y: 550, below: false });
    const wide = { x: 0, y: 560, w: 1200, h: 140 };
    expect(placeToolbar({ anchor: { x: 500, y: 600, w: 180, h: 100 }, size, viewport, clearance: 0, avoid: [wide] }).y).toBe(510);
  });
});
