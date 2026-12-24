import { describe, expect, it } from "vitest";
import {
  applyWheel,
  frameToHostPoint,
  gestureCamera,
  isDiscreteWheel,
  pinchCamera,
  wheelZoomFactor,
  ZOOM_STEP,
  clampZoom,
  fitBounds,
  MAX_ZOOM,
  MIN_ZOOM,
  panBy,
  screenToWorld,
  snapCameraToDpr,
  zoomAt,
  zoomStep,
  type Camera,
  noteWritingCamera,
} from "./camera";
import { cameraKey, parseSavedCamera } from "./savedCamera";
import { BOARD_WHEEL, createSwipeDetector, hasScrollRoom, resolveWheelTarget, WHEEL_LOCK_MS } from "./wheelTarget";
import {
  MIN_FLING_PX_PER_S,
  PAN_SPEED_KEPT_PER_MS,
  retargetZoomSpring,
  stepPanInertia,
  stepZoomSpring,
  type ZoomSpring,
  criticallyDampedGlide,
  GLIDE_OMEGA_KEY,
  stepSpringCamera,
  ZERO_GLIDE_VELOCITY,
} from "./cameraMotion";
import { unionBoundsOrNull } from "./planeGeometry";
import { flingDistance, worldToScreen } from "./camera.reference";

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
    expect(unionBoundsOrNull([])).toBeNull();
    expect(unionBoundsOrNull([{ x: 0, y: 0, w: 10, h: 10 }, { x: -5, y: 20, w: 10, h: 5 }])).toEqual({ x: -5, y: 0, w: 15, h: 25 });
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

  it("keeps an 80px margin on a desktop and a narrower one on a phone", () => {
    const wide = { x: 0, y: 0, w: 2000, h: 100 };
    expect(fitBounds(wide, { w: 1440, h: 900 }).z).toBeCloseTo((1440 - 160) / 2000);
    expect(fitBounds(wide, { w: 390, h: 844 }).z).toBeCloseTo((390 * 0.84) / 2000);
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

describe("noteWritingCamera", () => {
  const phone = { w: 402, h: 874 };

  it("pans only as far as needed to see the editor beside an open drawer on desktop", () => {
    const viewport = { w: 1200, h: 800 };
    const box = { x: 800, y: 200, w: 208, h: 72 };
    const cam = { x: 0, y: 30, z: 1 };
    expect(noteWritingCamera(box, cam, viewport)).toEqual(cam);
    expect(noteWritingCamera(box, cam, viewport, { right: 320 })).toEqual({ x: -144, y: 30, z: 1 });
    expect(noteWritingCamera({ ...box, y: 750 }, cam, viewport)).toEqual({ x: 0, y: -106, z: 1 });
  });

  it("brings a far-off note to a readable size in the top half of the phone", () => {
    const box = { x: 1900, y: 700, w: 208, h: 72 };
    const cam = noteWritingCamera(box, { x: 16, y: 312, z: 0.23 }, phone);
    expect(cam.z).toBe(1.2);
    expect(cam.x + (box.x + box.w / 2) * cam.z).toBeCloseTo(phone.w / 2);
    expect(cam.y + (box.y + box.h) * cam.z).toBeLessThan(phone.h / 2);
  });

  it("keeps a closer zoom, but never lets the note grow wider than the phone", () => {
    const box = { x: 0, y: 0, w: 208, h: 72 };
    expect(noteWritingCamera(box, { x: 0, y: 0, z: 1.5 }, phone).z).toBe(1.5);
    expect(noteWritingCamera(box, { x: 0, y: 0, z: 4 }, phone).z * box.w).toBeCloseTo(phone.w - 32);
  });
});

describe("resolveWheelTarget", () => {
  const idle = { target: null, at: 0 } as const;

  it("pans the canvas over a selected card that cannot scroll (short card, image)", () => {
    expect(resolveWheelTarget(idle, 1000, { cardId: "img", scrollable: false, vertical: true }).target).toBe(BOARD_WHEEL);
  });

  it("pans the canvas on a horizontal two-finger swipe over a vertically scrollable card", () => {
    const swipe = resolveWheelTarget(idle, 1000, { cardId: "c1", scrollable: true, vertical: false });
    expect(swipe.target).toBe(BOARD_WHEEL);
    expect(resolveWheelTarget(swipe.next, 1100, { cardId: "c1", scrollable: true, vertical: true }).target).toBe(BOARD_WHEEL);
  });

  it("scrolls a card only while it has room in the wheel direction, then lets a fresh gesture pan", () => {
    const start = resolveWheelTarget(idle, 1000, { cardId: "c1", scrollable: true, vertical: true });
    expect(start.target).toBe("c1");
    const edge = resolveWheelTarget(start.next, 1000 + WHEEL_LOCK_MS, { cardId: "c1", scrollable: false, vertical: false });
    expect(edge.target).toBe("c1");
    const fresh = resolveWheelTarget(edge.next, edge.next.at + WHEEL_LOCK_MS + 1, { cardId: "c1", scrollable: false, vertical: true });
    expect(fresh.target).toBe(BOARD_WHEEL);
    expect(fresh.next).toEqual({ target: BOARD_WHEEL, at: edge.next.at + WHEEL_LOCK_MS + 1 });
  });

  it("keeps a canvas pan on the canvas when the cursor sweeps over a scrollable card", () => {
    const pan = resolveWheelTarget(idle, 1000, { cardId: null, scrollable: false, vertical: true });
    expect(pan.target).toBe(BOARD_WHEEL);
    expect(resolveWheelTarget(pan.next, 1100, { cardId: "c1", scrollable: true, vertical: true }).target).toBe(BOARD_WHEEL);
  });

  it("drops a card lock when the pointer moves onto another surface", () => {
    const start = resolveWheelTarget(idle, 1000, { cardId: "c1", scrollable: true, vertical: true });
    expect(resolveWheelTarget(start.next, 1050, { cardId: "c2", scrollable: true, vertical: true }).target).toBe("c2");
    expect(resolveWheelTarget(start.next, 1050, { cardId: null, scrollable: false, vertical: true }).target).toBe(BOARD_WHEEL);
  });
});

describe("createSwipeDetector", () => {
  const swipesIn = (steps: readonly (readonly [wait: number, deltaY: number, deltaX?: number])[]): boolean[] => {
    const startsSwipe = createSwipeDetector();
    let timeStamp = 1000;
    return steps.map(([wait, deltaY, deltaX = 0]) => startsSwipe({ deltaX, deltaY, clientX: 0, clientY: 0, timeStamp: (timeStamp += wait) }));
  };

  it.each([
    ["a swipe that ramps up", [[0, 9], [16, 1], [100, 1], [16, 3], [16, 7], [16, 15]], 4],
    ["a swipe after the longest gap", [[0, 20], [16, 3], [WHEEL_LOCK_MS, 8], [16, 16], [16, 17], [16, 40]], 2],
    ["a swipe back or sideways", [[0, 20], [16, 1], [80, -1], [16, 0, -4]], 3],
  ] as const)("finds %s once", (_name, steps, at) => {
    expect(swipesIn(steps)).toEqual(steps.map((_, i) => i === at));
  });

  it.each([
    ["momentum fading out", [[0, 40], [16, 20], [16, 8], [33, 2], [60, 1], [90, 1], [60, 1]]],
    ["a busy page combining the last few ticks", [[0, 8], [16, 4], [16, 3], [120, 15], [16, 2], [16, 1]]],
    ["a busy page combining a slow tail", [[0, 4], [16, 2], [120, 9], [16, 1], [16, 1]]],
    ["momentum after a busy page", [[0, 12], [16, 11], [112, 70], [16, 10], [0, 9], [33, 18]]],
    ["a gesture after a full pause", [[0, 40], [WHEEL_LOCK_MS + 1, 1], [16, 30]]],
    ["a gesture that speeds up without a gap", [[0, 1], [79, 1], [16, 30]]],
    ["a slow drag", [[0, 1], [90, 1], [16, 3], [16, 3]]],
    ["fingers that rest, then turn back at a steady speed", [[0, 6], [228, -6], [16, -7], [16, -6]]],
    ["a mouse wheel that spins faster", [[0, 40], [120, 40], [60, 40], [20, 40]]],
  ] as const)("ignores %s", (_name, steps) => {
    expect(swipesIn(steps)).not.toContain(true);
  });
});

describe("hasScrollRoom", () => {
  it("checks the edge the wheel pushes toward", () => {
    expect(hasScrollRoom(0, 300, 10)).toBe(true);
    expect(hasScrollRoom(0, 300, -10)).toBe(false);
    expect(hasScrollRoom(300, 300, 10)).toBe(false);
    expect(hasScrollRoom(300, 300, -10)).toBe(true);
    expect(hasScrollRoom(120, 300, 0)).toBe(false);
    expect(hasScrollRoom(0, 0, 10)).toBe(false);
  });
});

describe("discrete wheel zoom", () => {
  it("tells stepped mouse wheels from trackpad pinch", () => {
    expect(isDiscreteWheel({ deltaMode: 1, deltaX: 0, deltaY: 3 })).toBe(true);
    expect(isDiscreteWheel({ deltaMode: 0, deltaX: 0, deltaY: -100 })).toBe(true);
    expect(isDiscreteWheel({ deltaMode: 0, deltaX: 0, deltaY: 120 })).toBe(true);
    expect(isDiscreteWheel({ deltaMode: 0, deltaX: 0, deltaY: 2.75 })).toBe(false);
    expect(isDiscreteWheel({ deltaMode: 0, deltaX: 0, deltaY: 12 })).toBe(false);
    expect(isDiscreteWheel({ deltaMode: 0, deltaX: 4, deltaY: 100 })).toBe(false);
  });

  it("zooms one ZOOM_STEP per detent, capped at two", () => {
    expect(wheelZoomFactor({ deltaMode: 0, deltaY: -100 })).toBeCloseTo(ZOOM_STEP, 9);
    expect(wheelZoomFactor({ deltaMode: 0, deltaY: 100 })).toBeCloseTo(1 / ZOOM_STEP, 9);
    expect(wheelZoomFactor({ deltaMode: 1, deltaY: -3 })).toBeCloseTo(ZOOM_STEP, 9);
    expect(wheelZoomFactor({ deltaMode: 2, deltaY: 1 })).toBeCloseTo(1 / ZOOM_STEP, 9);
    expect(wheelZoomFactor({ deltaMode: 0, deltaY: -1000 })).toBeCloseTo(ZOOM_STEP ** 2, 9);
  });

  const run = (spring: ZoomSpring, frames: number) => {
    let s = spring;
    let cam: Camera = cam0;
    for (let i = 0; i < frames; i++) {
      const r = stepZoomSpring(s, 1 / 60);
      s = r.spring;
      cam = r.camera;
      if (r.settled) return { cam, s, frames: i + 1, settled: true };
    }
    return { cam, s, frames, settled: false };
  };
  const cam0: Camera = { x: 100, y: 50, z: 1 };
  const cursor = { x: 640, y: 360 };

  it("springs to the goal over ~180ms with the cursor's world point pinned and no overshoot", () => {
    const spring = retargetZoomSpring(cam0, null, cursor, ZOOM_STEP);
    const pinned = screenToWorld(cam0, cursor);
    const first = stepZoomSpring(spring, 1 / 60);
    expect(first.camera.z).toBeGreaterThan(1);
    expect(first.camera.z).toBeLessThan(1.1);
    close(screenToWorld(first.camera, cursor), pinned);
    let s = first.spring;
    let lastZ = first.camera.z;
    for (let i = 0; i < 30; i++) {
      const r = stepZoomSpring(s, 1 / 60);
      expect(r.camera.z).toBeGreaterThanOrEqual(lastZ - 1e-12);
      expect(r.camera.z).toBeLessThanOrEqual(ZOOM_STEP + 1e-9);
      close(screenToWorld(r.camera, cursor), pinned);
      lastZ = r.camera.z;
      s = r.spring;
    }
    const done = run(spring, 60);
    expect(done.settled).toBe(true);
    expect(done.frames).toBeLessThanOrEqual(16);
    expect(done.cam.z).toBe(Math.exp(Math.log(ZOOM_STEP)));
    expect(done.s.velocity).toBe(0);
  });

  it("retargets rapid ticks from the live zoom, keeping velocity and compounding the goal", () => {
    const a = retargetZoomSpring(cam0, null, cursor, ZOOM_STEP);
    const mid = stepZoomSpring(a, 1 / 60);
    const b = retargetZoomSpring(mid.camera, mid.spring, { x: 200, y: 100 }, ZOOM_STEP);
    expect(b.velocity).toBe(mid.spring.velocity);
    expect(b.velocity).toBeGreaterThan(0);
    expect(b.goal).toBeCloseTo(2 * Math.log(ZOOM_STEP), 12);
    expect(b.lnZ).toBeCloseTo(Math.log(mid.camera.z), 12);
    const next = stepZoomSpring(b, 0);
    close(next.camera, mid.camera);
  });

  it("clamps the goal to the zoom range", () => {
    expect(retargetZoomSpring({ x: 0, y: 0, z: MAX_ZOOM }, null, cursor, 4).goal).toBeCloseTo(Math.log(MAX_ZOOM), 12);
    expect(retargetZoomSpring({ x: 0, y: 0, z: MIN_ZOOM }, null, cursor, 0.25).goal).toBeCloseTo(Math.log(MIN_ZOOM), 12);
  });
});

describe("pan inertia", () => {
  it("decays exponentially at Apple's 0.994/ms and coasts the analytic fling distance", () => {
    let cam: Camera = { x: 0, y: 0, z: 1 };
    let v = { x: 1200, y: -600 };
    const first = stepPanInertia(cam, v, 16);
    expect(first.velocity.x).toBeCloseTo(1200 * PAN_SPEED_KEPT_PER_MS ** 16, 6);
    expect(first.camera.x).toBeGreaterThan(0);
    expect(first.camera.y).toBeLessThan(0);
    let frames = 0;
    let settled = false;
    while (!settled && frames < 600) {
      const r = stepPanInertia(cam, v, 16);
      cam = r.camera;
      v = r.velocity;
      settled = r.settled;
      frames++;
    }
    expect(settled).toBe(true);
    expect(v).toEqual({ x: 0, y: 0 });
    expect(cam.x).toBeGreaterThan(flingDistance(1200) * 0.97);
    expect(cam.x).toBeLessThan(flingDistance(1200));
    expect(cam.z).toBe(1);
  });

  it("is frame-rate independent", () => {
    const one = stepPanInertia({ x: 0, y: 0, z: 1 }, { x: 900, y: 0 }, 32);
    const half = stepPanInertia({ x: 0, y: 0, z: 1 }, { x: 900, y: 0 }, 16);
    const two = stepPanInertia(half.camera, half.velocity, 16);
    expect(two.camera.x).toBeCloseTo(one.camera.x, 9);
    expect(two.velocity.x).toBeCloseTo(one.velocity.x, 9);
  });

  it("settles a slow release immediately", () => {
    const r = stepPanInertia({ x: 5, y: 5, z: 2 }, { x: MIN_FLING_PX_PER_S / 8, y: 0 }, 16);
    expect(r.settled).toBe(true);
    expect(r.velocity).toEqual({ x: 0, y: 0 });
  });
});

describe("two-finger touch pinch and Safari gesture", () => {
  const start: Camera = { x: 40, y: -20, z: 1 };

  it("zooms around the pinch midpoint by the change in finger spread", () => {
    const from = [{ x: 400, y: 300 }, { x: 600, y: 300 }] as const;
    const to = [{ x: 300, y: 300 }, { x: 700, y: 300 }] as const;
    const next = pinchCamera(start, from, to);
    expect(next.z).toBeCloseTo(2, 9);
    close(screenToWorld(next, { x: 500, y: 300 }), screenToWorld(start, { x: 500, y: 300 }));
  });

  it("pans with the midpoint when the spread holds", () => {
    const from = [{ x: 400, y: 300 }, { x: 600, y: 300 }] as const;
    const to = [{ x: 450, y: 380 }, { x: 650, y: 380 }] as const;
    expect(pinchCamera(start, from, to)).toEqual({ x: 90, y: 60, z: 1 });
  });

  it("clamps zoom and survives coincident fingers", () => {
    const from = [{ x: 0, y: 0 }, { x: 10, y: 0 }] as const;
    expect(pinchCamera(start, from, [{ x: 0, y: 0 }, { x: 100000, y: 0 }]).z).toBe(MAX_ZOOM);
    expect(Number.isFinite(pinchCamera(start, [{ x: 5, y: 5 }, { x: 5, y: 5 }], from).z)).toBe(true);
  });

  it("scales a Safari gesture from its start camera around the anchor", () => {
    const anchor = { x: 320, y: 200 };
    const next = gestureCamera(start, anchor, 1.5);
    expect(next.z).toBeCloseTo(1.5, 9);
    close(screenToWorld(next, anchor), screenToWorld(start, anchor));
    expect(gestureCamera(start, anchor, Number.NaN)).toEqual(start);
    expect(gestureCamera(start, anchor, 0)).toEqual(start);
  });
});

describe("frameToHostPoint", () => {
  it("maps iframe client px through the frame's scaled box onto host client px", () => {
    const rect = { left: 100, top: 60, width: 600, height: 450 };
    expect(frameToHostPoint(rect, { w: 400, h: 300 }, { x: 0, y: 0 })).toEqual({ x: 100, y: 60 });
    expect(frameToHostPoint(rect, { w: 400, h: 300 }, { x: 200, y: 100 })).toEqual({ x: 400, y: 210 });
    expect(frameToHostPoint(rect, { w: 0, h: 0 }, { x: 10, y: 10 })).toEqual({ x: 110, y: 70 });
  });
});

describe("sidebar-aware framing, log camera, and spring curve", () => {
  it("centers bounds inside the unobstructed viewport when sidebar/drawer insets are set", () => {
    const vp = { w: 1200, h: 800 };
    const box = { x: 0, y: 0, w: 400, h: 400 };
    const bare = fitBounds(box, vp, 80, 1);
    const withLeft = fitBounds(box, vp, 80, 1, { left: 260 });
    expect(withLeft.x - bare.x).toBeCloseTo(130, 5);
  });

  it("converges smoothly with a critically damped spring, preserves velocity on retarget, and snaps DPR", () => {
    const vp = { w: 1200, h: 800 };
    let cur: Camera = { x: 0, y: 0, z: 1 };
    let vel = ZERO_GLIDE_VELOCITY;
    const target: Camera = { x: -1000, y: 0, z: 1 };

    const first = stepSpringCamera(cur, vel, target, vp, 1 / 60, GLIDE_OMEGA_KEY);
    expect(Math.abs(first.camera.x)).toBeGreaterThan(45);
    expect(Math.abs(first.camera.x)).toBeLessThan(65);
    expect(first.velocity.vx).toBeGreaterThan(0);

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

    const mid = stepSpringCamera({ x: 0, y: 0, z: 1 }, ZERO_GLIDE_VELOCITY, { x: -600, y: 0, z: 1 }, vp, 1 / 60);
    const retarget = stepSpringCamera(mid.camera, mid.velocity, { x: -1200, y: 0, z: 1 }, vp, 1 / 60);
    expect(retarget.velocity.vx).toBeGreaterThan(mid.velocity.vx);

    expect(snapCameraToDpr({ x: 10.37, y: -4.62, z: 1 }, 2)).toEqual({ x: 10.5, y: -4.5, z: 1 });
  });

  it("criticallyDampedGlide starts at 0, reaches 1 at t=1, and never overshoots", () => {
    expect(criticallyDampedGlide(0)).toBe(0);
    expect(criticallyDampedGlide(1)).toBeCloseTo(1, 6);
    expect(criticallyDampedGlide(0.3)).toBeGreaterThan(0.5);
    expect(criticallyDampedGlide(0.5)).toBeLessThan(1);
  });
});
