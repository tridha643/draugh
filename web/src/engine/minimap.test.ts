import { describe, expect, it } from "vitest";
import type { InkShape } from "../types";
import {
  boundsToMinimap,
  DRAG_SLOP_PX,
  exceedsSlop,
  MINIMAP_SIZE,
  minimapGrabOffset,
  minimapInk,
  minimapPointToCamera,
  minimapToWorld,
  minimapTransform,
  minimapWorld,
  viewCenterOffset,
  viewportWorldRect,
  worldToMinimap,
  clampViewRect,
} from "./minimap";

describe("minimap", () => {
  it("derives the world rect the camera shows", () => {
    expect(viewportWorldRect({ x: -100, y: -50, z: 2 }, { w: 800, h: 600 })).toEqual({ x: 50, y: 25, w: 400, h: 300 });
  });

  it("fits world bounds into 164×104 with padding, centered", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    expect(MINIMAP_SIZE).toEqual({ w: 164, h: 104 });
    expect(t.scale).toBeCloseTo(0.1);
    expect(worldToMinimap(t, { x: 0, y: 0 })).toEqual({ x: 8, y: 30 });
    const box = boundsToMinimap(t, { x: 0, y: 0, w: 1480, h: 440 });
    expect(box.x + box.w).toBeCloseTo(156);
    expect(box.y + box.h / 2).toBeCloseTo(52);
  });

  it("round-trips world ↔ minimap points", () => {
    const t = minimapTransform({ x: -300, y: 120, w: 2000, h: 900 });
    const p = { x: 412, y: 377 };
    const back = minimapToWorld(t, worldToMinimap(t, p));
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it("guards degenerate (zero-size) world bounds", () => {
    const t = minimapTransform({ x: 10, y: 10, w: 0, h: 0 });
    expect(Number.isFinite(t.scale)).toBe(true);
  });

  it("centers the clicked world point while keeping zoom", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    const vp = { w: 1000, h: 600 };
    const cam = minimapPointToCamera(t, worldToMinimap(t, { x: 700, y: 200 }), { x: 0, y: 0, z: 0.5 }, vp);
    expect(cam.z).toBe(0.5);
    expect(cam.x).toBeCloseTo(500 - 350);
    expect(cam.y).toBeCloseTo(300 - 100);
    const view = viewportWorldRect(cam, vp);
    expect(view.x + view.w / 2).toBeCloseTo(700);
    expect(view.y + view.h / 2).toBeCloseTo(200);
  });

  it("anchors to padded board content, so camera moves never rescale it", () => {
    const content = { x: 0, y: 0, w: 2000, h: 1000 };
    expect(minimapWorld(content, { x: 9e4, y: 9e4, w: 10, h: 10 })).toEqual({ x: -440, y: -440, w: 2880, h: 1880 });
    expect(minimapWorld({ x: 0, y: 0, w: 100, h: 50 }, { x: 0, y: 0, w: 1, h: 1 })).toEqual({ x: -240, y: -240, w: 580, h: 530 });
    const view = { x: 5, y: 6, w: 800, h: 600 };
    expect(minimapWorld(null, view)).toBe(view);
    const a = minimapTransform(minimapWorld(content, viewportWorldRect({ x: 0, y: 0, z: 1 }, { w: 800, h: 600 })));
    const b = minimapTransform(minimapWorld(content, viewportWorldRect({ x: -5000, y: 300, z: 0.4 }, { w: 800, h: 600 })));
    expect(b).toEqual(a);
  });

  it("grabs the viewport rect where it was pressed: zero jump on press, 1:1 drag after", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    const vp = { w: 1000, h: 600 };
    const cam = { x: -200, y: -50, z: 1 };
    const r = boundsToMinimap(t, viewportWorldRect(cam, vp));
    const press = { x: r.x + r.w * 0.8, y: r.y + r.h * 0.25 };
    const grab = minimapGrabOffset(t, press, cam, vp);
    expect(grab?.x).toBeCloseTo(r.w * 0.3);
    expect(grab?.y).toBeCloseTo(-r.h * 0.25);
    if (!grab) throw new Error("press inside the rect must grab it");
    const same = minimapPointToCamera(t, press, cam, vp, grab);
    expect(same.x).toBeCloseTo(cam.x);
    expect(same.y).toBeCloseTo(cam.y);
    const dragged = minimapPointToCamera(t, { x: press.x + 10, y: press.y }, cam, vp, grab);
    expect(dragged.x).toBeCloseTo(cam.x - 10 / t.scale);
    expect(minimapGrabOffset(t, { x: r.x - 5, y: r.y - 5 }, cam, vp)).toBeNull();
  });

  it("grabs a press on the rect's exact center instead of mistaking it for a miss", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    const vp = { w: 1000, h: 600 };
    const cam = { x: -200, y: -50, z: 1 };
    const r = boundsToMinimap(t, viewportWorldRect(cam, vp));
    const grab = minimapGrabOffset(t, { x: r.x + r.w / 2, y: r.y + r.h / 2 }, cam, vp);
    expect(grab?.x).toBeCloseTo(0);
    expect(grab?.y).toBeCloseTo(0);
  });

  it("hit-tests the rect as drawn: a view pinned to the edge is grabbable, and its drag stays 1:1", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    const vp = { w: 1000, h: 600 };
    // The camera looks far right of the board, so the true rect is off the map and the drawn one pins to the right edge.
    const cam = { x: -6000, y: 0, z: 1 };
    const real = boundsToMinimap(t, viewportWorldRect(cam, vp));
    const drawn = clampViewRect(real);
    expect(real.x).toBeGreaterThan(MINIMAP_SIZE.w);
    const press = { x: drawn.x + drawn.w / 2, y: drawn.y + drawn.h / 2 };
    const grab = minimapGrabOffset(t, press, cam, vp);
    if (!grab) throw new Error("the drawn rect must be grabbable");
    expect(minimapPointToCamera(t, press, cam, vp, grab).x).toBeCloseTo(cam.x);
    expect(minimapPointToCamera(t, { x: press.x - 4, y: press.y }, cam, vp, grab).x).toBeCloseTo(cam.x + 4 / t.scale);
    // Where the true rect would be if it were not clamped is empty map: a press there is a miss.
    expect(minimapGrabOffset(t, { x: 20, y: 20 }, cam, vp)).toBeNull();
  });

  it("measures a pointer's offset from the true view center, for taking over a glide without a jump", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    const vp = { w: 1000, h: 600 };
    const cam = { x: -200, y: -50, z: 1 };
    const p = { x: 90, y: 61 };
    const offset = viewCenterOffset(t, p, cam, vp);
    const back = minimapPointToCamera(t, p, cam, vp, offset);
    expect(back.x).toBeCloseTo(cam.x);
    expect(back.y).toBeCloseTo(cam.y);
  });

  it("tells a click's jitter from a drag", () => {
    const from = { x: 50, y: 40 };
    expect(exceedsSlop(from, from)).toBe(false);
    expect(exceedsSlop(from, { x: 52, y: 42 })).toBe(false);
    expect(exceedsSlop(from, { x: 50 + DRAG_SLOP_PX, y: 40 })).toBe(false);
    expect(exceedsSlop(from, { x: 50 + DRAG_SLOP_PX + 0.5, y: 40 })).toBe(true);
    expect(exceedsSlop(from, { x: 47, y: 37 })).toBe(true);
    expect(exceedsSlop(from, { x: 51, y: 40 }, 0.5)).toBe(true);
  });

  it("clips the viewport rect inside the minimap and pins off-map views to the edge", () => {
    expect(clampViewRect({ x: 20, y: 10, w: 40, h: 30 })).toEqual({ x: 20, y: 10, w: 40, h: 30 });
    expect(clampViewRect({ x: -50, y: -20, w: 400, h: 400 })).toEqual({ x: 0.5, y: 0.5, w: 163, h: 103 });
    expect(clampViewRect({ x: 500, y: 40, w: 30, h: 10 })).toEqual({ x: 161.5, y: 40, w: 2, h: 10 });
    expect(clampViewRect({ x: -90, y: 40, w: 30, h: 1 })).toEqual({ x: 0.5, y: 40, w: 2, h: 2 });
  });

  describe("ink", () => {
    const t = minimapTransform({ x: 0, y: 0, w: 1480, h: 440 });
    const base = { id: "i", seed: 1 };

    it("draws lines and arrows as their chord", () => {
      const arrow: InkShape = { ...base, kind: "arrow", x1: 0, y1: 0, x2: 1480, y2: 440, curve: { x: 700, y: 0 } };
      const a = worldToMinimap(t, { x: 0, y: 0 });
      const b = worldToMinimap(t, { x: 1480, y: 440 });
      expect(minimapInk(t, arrow, { x: 0, y: 0, w: 1480, h: 440 })).toEqual({ kind: "segment", x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      expect(minimapInk(t, { ...arrow, kind: "line" }, { x: 0, y: 0, w: 1480, h: 440 }).kind).toBe("segment");
    });

    it("thins a long pen stroke to a short polyline that keeps both ends", () => {
      const points = Array.from({ length: 200 }, (_, i) => [i * 5, i % 2 === 0 ? 100 : 120, 0.5] as const);
      const glyph = minimapInk(t, { ...base, kind: "stroke", size: 4, points }, { x: 0, y: 100, w: 995, h: 20 });
      if (glyph.kind !== "path") throw new Error("a stroke draws as a path");
      const drawn = glyph.points.split(" ");
      expect(drawn).toHaveLength(12);
      const first = worldToMinimap(t, { x: 0, y: 100 });
      const last = worldToMinimap(t, { x: 995, y: 120 });
      expect(drawn[0]).toBe(`${first.x.toFixed(1)},${first.y.toFixed(1)}`);
      expect(drawn.at(-1)).toBe(`${last.x.toFixed(1)},${last.y.toFixed(1)}`);
    });

    it("keeps every point of a short stroke and falls back to bounds for a single dot", () => {
      const short = minimapInk(t, { ...base, kind: "stroke", size: 4, points: [[0, 0, 1], [10, 10, 1], [20, 0, 1]] }, { x: 0, y: 0, w: 20, h: 10 });
      expect(short.kind === "path" ? short.points.split(" ") : []).toHaveLength(3);
      expect(minimapInk(t, { ...base, kind: "stroke", size: 4, points: [[5, 5, 1]] }, { x: 5, y: 5, w: 0, h: 0 }).kind).toBe("box");
    });

    it("draws ovals as an ellipse and every other shape as its bounds", () => {
      const bounds = { x: 100, y: 100, w: 400, h: 200 };
      const box = boundsToMinimap(t, bounds);
      const shape = { ...base, x1: 100, y1: 100, x2: 500, y2: 300 };
      expect(minimapInk(t, { ...shape, kind: "ellipse" }, bounds)).toEqual({ kind: "ellipse", cx: box.x + box.w / 2, cy: box.y + box.h / 2, rx: box.w / 2, ry: box.h / 2 });
      expect(minimapInk(t, { ...shape, kind: "rect" }, bounds)).toEqual({ kind: "box", ...box });
      expect(minimapInk(t, { ...shape, kind: "diamond" }, bounds)).toEqual({ kind: "box", ...box });
      expect(minimapInk(t, { ...base, kind: "text", x: 100, y: 100, text: "hi", size: 20 }, bounds)).toEqual({ kind: "box", ...box });
    });
  });
});
