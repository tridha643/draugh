import { describe, expect, it } from "vitest";
import { applyWheel, cameraKey, clampZoom, fitBounds, MAX_ZOOM, MIN_ZOOM, panBy, parseSavedCamera, screenToWorld, unionBounds, worldToScreen, zoomAt, zoomStep, type Camera } from "./camera";

const cam: Camera = { x: 120, y: -40, z: 1.5 };
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("world ↔ screen", () => {
  it("round-trips a point through both transforms", () => {
    const p = { x: 37.5, y: -912 };
    close(screenToWorld(cam, worldToScreen(cam, p)), p);
  });

  it("maps world origin to the camera offset", () => {
    expect(worldToScreen(cam, { x: 0, y: 0 })).toEqual({ x: 120, y: -40 });
  });
});

describe("zoomAt", () => {
  it("keeps the world point under the cursor fixed", () => {
    const cursor = { x: 400, y: 300 };
    const before = screenToWorld(cam, cursor);
    const next = zoomAt(cam, cursor, 3);
    close(screenToWorld(next, cursor), before);
    expect(next.z).toBe(3);
  });

  it("clamps to the zoom range", () => {
    expect(zoomAt(cam, { x: 0, y: 0 }, 1000).z).toBe(MAX_ZOOM);
    expect(zoomAt(cam, { x: 0, y: 0 }, 0).z).toBe(MIN_ZOOM);
    expect(clampZoom(1)).toBe(1);
  });

  it("zoomStep in then out returns to the same camera", () => {
    const vp = { w: 1200, h: 800 };
    const back = zoomStep(zoomStep(cam, vp, 1), vp, -1);
    expect(back.z).toBeCloseTo(cam.z, 9);
    expect(back.x).toBeCloseTo(cam.x, 9);
    expect(back.y).toBeCloseTo(cam.y, 9);
  });
});

describe("applyWheel", () => {
  const base = { deltaMode: 0, ctrlKey: false, metaKey: false, x: 500, y: 250 };

  it("pans with plain trackpad scroll", () => {
    expect(applyWheel(cam, { ...base, deltaX: 10, deltaY: -20 })).toEqual(panBy(cam, -10, 20));
  });

  it("scales line-mode deltas", () => {
    expect(applyWheel(cam, { ...base, deltaMode: 1, deltaX: 0, deltaY: 2 }).y).toBe(cam.y - 32);
  });

  it("zooms toward the cursor on pinch / ⌘-wheel", () => {
    const zoomIn = applyWheel(cam, { ...base, ctrlKey: true, deltaX: 0, deltaY: -10 });
    expect(zoomIn.z).toBeGreaterThan(cam.z);
    close(screenToWorld(zoomIn, { x: 500, y: 250 }), screenToWorld(cam, { x: 500, y: 250 }));
    expect(applyWheel(cam, { ...base, metaKey: true, deltaX: 0, deltaY: 10 }).z).toBeLessThan(cam.z);
  });

  it("caps a single mouse-wheel notch so zoom never jumps", () => {
    const jump = applyWheel(cam, { ...base, ctrlKey: true, deltaX: 0, deltaY: 1000 });
    expect(jump.z / cam.z).toBeGreaterThan(0.7);
  });
});

describe("fit to board", () => {
  it("unions bounds and returns null for nothing", () => {
    expect(unionBounds([])).toBeNull();
    expect(unionBounds([{ x: 0, y: 0, w: 10, h: 10 }, { x: -5, y: 20, w: 10, h: 5 }])).toEqual({ x: -5, y: 0, w: 15, h: 25 });
  });

  it("centers the bounds and fits inside the padded viewport", () => {
    const bounds = { x: 100, y: 100, w: 2000, h: 500 };
    const vp = { w: 1000, h: 800 };
    const fitted = fitBounds(bounds, vp, 50);
    expect(fitted.z).toBeCloseTo(900 / 2000);
    close(worldToScreen(fitted, { x: 1100, y: 350 }), { x: 500, y: 400 });
    const tl = worldToScreen(fitted, { x: 100, y: 100 });
    expect(tl.x).toBeGreaterThanOrEqual(50 - 1e-9);
  });

  it("never zooms in past 100% for a small board", () => {
    expect(fitBounds({ x: 0, y: 0, w: 10, h: 10 }, { w: 1000, h: 800 }).z).toBe(1);
  });
});

describe("parseSavedCamera", () => {
  it("restores a finite in-bounds camera and rejects anything else", () => {
    expect(parseSavedCamera(JSON.stringify({ x: -120.5, y: 40, zoom: 1.75 }))).toEqual({ x: -120.5, y: 40, z: 1.75 });
    for (const bad of [null, "", "{", "null", "[]", '{"x":0,"y":0}', '{"x":"1","y":0,"zoom":1}']) expect(parseSavedCamera(bad)).toBeNull();
    expect(parseSavedCamera(JSON.stringify({ x: 0, y: 0, zoom: MAX_ZOOM * 2 }))).toBeNull();
    expect(parseSavedCamera(JSON.stringify({ x: 0, y: 0, zoom: MIN_ZOOM / 2 }))).toBeNull();
  });
});

describe("cameraKey", () => {
  it("keeps main on the original key and gives every other board its own", () => {
    expect(cameraKey("main")).toBe("desk.camera");
    expect(cameraKey("retry-flow")).toBe("desk.camera.retry-flow");
  });
});
