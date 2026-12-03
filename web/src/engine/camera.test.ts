import { describe, expect, it } from "vitest";
import { applyWheel, cameraKey, clampZoom, criticallyDampedGlide, fitBounds, GLIDE_OMEGA_KEY, MAX_ZOOM, MIN_ZOOM, panBy, parseSavedCamera, resolveWheelTarget, screenToWorld, snapCameraToDpr, stepSpringCamera, unionBounds, WHEEL_LOCK_MS, worldToScreen, ZERO_GLIDE_VELOCITY, zoomAt, zoomStep, type Camera } from "./camera";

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

describe("resolveWheelTarget", () => {
  const idle = { target: null, at: 0 } as const;

  it("always locks scroll to a focused (selected or engaged) card under the pointer, ignoring diagonal drift", () => {
    const first = resolveWheelTarget(idle, 1000, { cardId: "c1", focused: true, scrollable: true, vertical: false });
    expect(first.target).toBe("c1");
    // Even if a focused card does not overflow, scrolling on it does not move the screen.
    const fit = resolveWheelTarget(idle, 1000, { cardId: "c2", focused: true, scrollable: false, vertical: true });
    expect(fit.target).toBe("c2");
    // Moving the pointer off the focused card onto empty canvas pans again immediately.
    const off = resolveWheelTarget(first.next, 1050, { cardId: null, focused: false, scrollable: false, vertical: true });
    expect(off.target).toBe("canvas");
  });

  it("locks a vertical scroll started on an overflowing card through inertia and diagonal wobble", () => {
    const start = resolveWheelTarget(idle, 1000, { cardId: "c1", focused: false, scrollable: true, vertical: true });
    expect(start.target).toBe("c1");
    // Subsequent horizontal jitter or overscroll ticks within WHEEL_LOCK_MS stay locked to c1.
    const wobble = resolveWheelTarget(start.next, 1000 + WHEEL_LOCK_MS - 10, { cardId: "c1", focused: false, scrollable: true, vertical: false });
    expect(wobble.target).toBe("c1");
    // After the gesture settles past WHEEL_LOCK_MS, a horizontal swipe pans the canvas again.
    const after = resolveWheelTarget(wobble.next, wobble.next.at + WHEEL_LOCK_MS + 1, { cardId: "c1", focused: false, scrollable: true, vertical: false });
    expect(after.target).toBe("canvas");
  });

  it("keeps a canvas pan locked to the canvas when the cursor sweeps over an unselected overflowing card", () => {
    const pan = resolveWheelTarget(idle, 1000, { cardId: null, focused: false, scrollable: false, vertical: true });
    expect(pan.target).toBe("canvas");
    const sweep = resolveWheelTarget(pan.next, 1100, { cardId: "c1", focused: false, scrollable: true, vertical: true });
    expect(sweep.target).toBe("canvas");
  });
});

describe("sidebar-aware framing, log camera, and spring curve", () => {
  it("centers bounds inside the unobstructed viewport when sidebar/drawer insets are set", () => {
    const vp = { w: 1200, h: 800 };
    const box = { x: 0, y: 0, w: 400, h: 400 };
    const bare = fitBounds(box, vp, 80, 1);
    const withLeft = fitBounds(box, vp, 80, 1, { left: 260 });
    // Unobstructed center shifts right by 130px (left / 2)
    expect(withLeft.x - bare.x).toBeCloseTo(130, 5);
  });

  it("converges smoothly with a critically damped spring, preserves velocity on retarget, and snaps DPR", () => {
    const vp = { w: 1200, h: 800 };
    let cur: Camera = { x: 0, y: 0, z: 1 };
    let vel = ZERO_GLIDE_VELOCITY;
    const target: Camera = { x: -1000, y: 0, z: 1 };

    // Frame 1 launches smoothly (~5.3% of travel, not an abrupt exponential jump)
    const first = stepSpringCamera(cur, vel, target, vp, 1 / 60, GLIDE_OMEGA_KEY);
    expect(Math.abs(first.camera.x)).toBeGreaterThan(45);
    expect(Math.abs(first.camera.x)).toBeLessThan(65);
    expect(first.velocity.vx).toBeGreaterThan(0);

    // Full 1000px hop settles cleanly under 500ms (~27 frames at 60fps) with zero overshoot
    cur = first.camera;
    vel = first.velocity;
    let frames = 1;
    let settled = first.settled;
    while (!settled && frames < 60) {
      const next = stepSpringCamera(cur, vel, target, vp, 1 / 60, GLIDE_OMEGA_KEY);
      expect(next.camera.x).toBeGreaterThanOrEqual(target.x - 1e-6);
      cur = next.camera;
      vel = next.velocity;
      settled = next.settled;
      frames++;
    }
    expect(settled).toBe(true);
    expect(frames).toBeLessThanOrEqual(32);
    expect(cur).toEqual(target);
    expect(vel).toEqual(ZERO_GLIDE_VELOCITY);

    // Mid-flight retarget carries velocity smoothly forward without snapping back
    const mid = stepSpringCamera({ x: 0, y: 0, z: 1 }, ZERO_GLIDE_VELOCITY, { x: -600, y: 0, z: 1 }, vp, 1 / 60);
    const retarget = stepSpringCamera(mid.camera, mid.velocity, { x: -1200, y: 0, z: 1 }, vp, 1 / 60);
    expect(retarget.velocity.vx).toBeGreaterThan(mid.velocity.vx);

    // DPR pixel snapping keeps coordinates crisp on 1x and 2x displays
    expect(snapCameraToDpr({ x: 10.37, y: -4.62, z: 1 }, 2)).toEqual({ x: 10.5, y: -4.5, z: 1 });
  });

  it("criticallyDampedGlide starts at 0, reaches 1 at t=1, and never overshoots", () => {
    expect(criticallyDampedGlide(0)).toBe(0);
    expect(criticallyDampedGlide(1)).toBeCloseTo(1, 6);
    expect(criticallyDampedGlide(0.3)).toBeGreaterThan(0.5);
    expect(criticallyDampedGlide(0.5)).toBeLessThan(1);
  });
});
