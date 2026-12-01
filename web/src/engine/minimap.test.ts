import { describe, expect, it } from "vitest";
import { boundsToMinimap, MINIMAP_SIZE, minimapPointToCamera, minimapToWorld, minimapTransform, viewportWorldRect, worldToMinimap } from "./minimap";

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
});
