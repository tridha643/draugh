import { describe, expect, it } from "vitest";
import {
  boundsToMinimap,
  MINIMAP_SIZE,
  minimapGrabOffset,
  minimapPointToCamera,
  minimapToWorld,
  minimapTransform,
  minimapWorld,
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
    expect(grab.x).toBeCloseTo(r.w * 0.3);
    expect(grab.y).toBeCloseTo(-r.h * 0.25);
    const same = minimapPointToCamera(t, press, cam, vp, grab);
    expect(same.x).toBeCloseTo(cam.x);
    expect(same.y).toBeCloseTo(cam.y);
    const dragged = minimapPointToCamera(t, { x: press.x + 10, y: press.y }, cam, vp, grab);
    expect(dragged.x).toBeCloseTo(cam.x - 10 / t.scale);
    expect(minimapGrabOffset(t, { x: r.x - 5, y: r.y - 5 }, cam, vp)).toEqual({ x: 0, y: 0 });
  });

  it("clips the viewport rect inside the minimap and pins off-map views to the edge", () => {
    expect(clampViewRect({ x: 20, y: 10, w: 40, h: 30 })).toEqual({ x: 20, y: 10, w: 40, h: 30 });
    expect(clampViewRect({ x: -50, y: -20, w: 400, h: 400 })).toEqual({ x: 0.5, y: 0.5, w: 163, h: 103 });
    expect(clampViewRect({ x: 500, y: 40, w: 30, h: 10 })).toEqual({ x: 161.5, y: 40, w: 2, h: 10 });
    expect(clampViewRect({ x: -90, y: 40, w: 30, h: 1 })).toEqual({ x: 0.5, y: 40, w: 2, h: 2 });
  });
});
