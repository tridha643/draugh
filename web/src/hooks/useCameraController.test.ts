// @vitest-environment happy-dom
import { createElement, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MinimapHandle } from "./canvasHandles";
import { IDENTITY, ZOOM_STEP, type Camera } from "../engine/camera";
import { WHEEL_LOCK_MS } from "../engine/wheelTarget";
import type { Board } from "../types";
import { CAMERA_SETTLE_MS } from "./useAppliedCamera";
import type { Gesture } from "./gestureTypes";
import { type CameraController, useCameraController } from "./useCameraController";

const emptyBoard: Board = { seq: 1, cards: [], edges: [], marks: [], ink: [], frames: [] };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) {
    flushSync(() => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface HarnessResult {
  readonly getController: () => CameraController;
  readonly rootEl: HTMLDivElement;
  readonly worldEl: HTMLDivElement;
  readonly zoomBtn: HTMLButtonElement;
  readonly syncCamera: ReturnType<typeof vi.fn>;
  readonly onMovingChange: ReturnType<typeof vi.fn>;
  readonly getZVarWrites: () => string[];
}

function mountCameraController(): HarnessResult {
  let controller: CameraController | null = null;
  const syncCamera = vi.fn();
  const onMovingChange = vi.fn();
  const zWrites: string[] = [];

  const rootEl = document.createElement("div");
  const worldEl = document.createElement("div");
  const zoomBtn = document.createElement("button");
  zoomBtn.textContent = "100%";

  const origSetProperty = worldEl.style.setProperty.bind(worldEl.style);
  vi.spyOn(worldEl.style, "setProperty").mockImplementation((prop: string, value: string | null, priority?: string) => {
    if (prop === "--z") zWrites.push(String(value));
    origSetProperty(prop, value, priority);
  });

  function Harness() {
    const rootRef = useRef<HTMLDivElement | null>(rootEl);
    const worldRef = useRef<HTMLDivElement | null>(worldEl);
    const minimapRef = useRef<MinimapHandle | null>({ syncCamera });
    const zoomTextRef = useRef<HTMLButtonElement | null>(zoomBtn);
    const gestureRef = useRef<Gesture | null>(null);
    controller = useCameraController({
      boardId: "test-board",
      sidebarOpen: false,
      activityOpen: false,
      timelineOpen: false,
      rootRef,
      worldRef,
      minimapRef,
      zoomTextRef,
      gestureRef,
      onCameraMovingChange: onMovingChange,
      setInstantUi: () => undefined,
      getPresentBoard: () => emptyBoard,
    });
    return null;
  }

  host = document.createElement("div");
  host.append(rootEl, worldEl, zoomBtn);
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root?.render(createElement(Harness)));

  return {
    getController: () => controller!,
    rootEl,
    worldEl,
    zoomBtn,
    syncCamera,
    onMovingChange,
    getZVarWrites: () => zWrites,
  };
}

describe("useCameraController opening view", () => {
  const board: Board = {
    ...emptyBoard,
    cards: [{ id: "a", kind: "html", title: "a", rev: 1, order: 0, frame: { x: 0, y: 0, w: 1000, h: 500, heightMode: "fixed" } }],
  };

  function mountResizable() {
    let resized: (size: { width: number; height: number }) => void = () => undefined;
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: (entries: unknown[]) => void) {
        resized = (contentRect) => callback([{ contentRect }]);
      }
      observe(): void {}
      disconnect(): void {}
    });
    const h = mountCameraController();
    const resize = (width: number, height: number) => {
      h.rootEl.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
      flushSync(() => resized({ width, height }));
    };
    return { ...h, resize };
  }

  it("refits when the first measured size was wrong", () => {
    const h = mountResizable();
    h.resize(402, 4_000_000);
    flushSync(() => h.getController().restoreCamera(board));
    expect(h.getController().cameraRef.current.y).toBeGreaterThan(1_000_000);
    h.resize(402, 714);
    const { y, z } = h.getController().cameraRef.current;
    expect(z).toBeCloseTo((402 - 32) / 1000, 5);
    expect(y).toBeGreaterThan(60);
    expect(y + 500 * z).toBeLessThan(714 - 112);
  });

  it("keeps the view you moved to", () => {
    const h = mountResizable();
    h.resize(402, 714);
    flushSync(() => h.getController().restoreCamera(board));
    const moved = { x: 5, y: 6, z: 2 };
    flushSync(() => h.getController().applyCamera(moved, true));
    h.resize(714, 402);
    expect(h.getController().cameraRef.current).toEqual(moved);
  });
});

describe("useCameraController zoom DOM updates", () => {
  it("defers inherited --z writes across continuous pinch/wheel zoom and commits once on settle", () => {
    vi.useFakeTimers();
    const h = mountCameraController();

    const steps: Camera[] = [
      { x: -20, y: -10, z: 0.75 },
      { x: -40, y: -20, z: 0.5 },
      { x: -60, y: -30, z: 0.25 },
      { x: -10, y: -5, z: 1.5 },
      { x: 15, y: 25, z: 2.4 },
    ];
    for (const cam of steps) {
      h.getController().applyCamera(cam, false);
    }

    expect(h.getZVarWrites()).toEqual([]);
    expect(h.worldEl.style.transform).toContain("scale(2.4)");
    expect(h.getController().liveZoom.get()).toBe(2.4);
    expect(h.zoomBtn.textContent).toBe("240%");
    expect(h.syncCamera).toHaveBeenCalledTimes(steps.length);
    expect(h.onMovingChange).toHaveBeenLastCalledWith(true);

    flushSync(() => {
      vi.advanceTimersByTime(CAMERA_SETTLE_MS);
    });
    expect(h.getZVarWrites()).toEqual(["2.4"]);
    expect(h.worldEl.style.getPropertyValue("--z")).toBe("2.4");
    expect(h.getController().camera.z).toBe(2.4);
    expect(h.onMovingChange).toHaveBeenLastCalledWith(false);
  });

  it("never writes --z during pure panning when zoom stays unchanged", () => {
    vi.useFakeTimers();
    const h = mountCameraController();

    h.getController().applyCamera({ x: 100, y: 50, z: IDENTITY.z }, false);
    h.getController().applyCamera({ x: 240, y: -30, z: IDENTITY.z }, false);
    flushSync(() => {
      vi.advanceTimersByTime(CAMERA_SETTLE_MS);
    });

    expect(h.getZVarWrites()).toEqual([]);
    expect(h.getController().camera).toEqual({ x: 240, y: -30, z: 1 });
  });

  it("defers --z during spring zoom animation and writes once when settled", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const h = mountCameraController();
    h.getController().glideCamera({ x: -120, y: -80, z: 2.5 });

    let now = 0;
    let ticks = 0;
    while (rafQueue.length > 0 && ticks < 200) {
      const cb = rafQueue.shift()!;
      now += 16;
      ticks++;
      flushSync(() => cb(now));
      if (rafQueue.length > 0) {
        expect(h.getZVarWrites()).toEqual([]);
      }
    }

    expect(ticks).toBeGreaterThan(1);
    expect(h.getZVarWrites()).toEqual(["2.5"]);
    expect(h.worldEl.style.getPropertyValue("--z")).toBe("2.5");
    expect(h.getController().camera.z).toBe(2.5);
    expect(h.onMovingChange).toHaveBeenLastCalledWith(false);
  });

  it("settles --z and camera state when an in-flight zoom glide is interrupted by stopCameraMotion", () => {
    vi.useFakeTimers();
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const h = mountCameraController();
    h.getController().glideCamera({ x: -120, y: -80, z: 2.5 });

    const frame1 = rafQueue.shift()!;
    flushSync(() => frame1(16));
    const frame2 = rafQueue.shift()!;
    flushSync(() => frame2(32));
    expect(h.getZVarWrites()).toEqual([]);

    const midZoom = h.getController().cameraRef.current.z;
    expect(midZoom).not.toBe(1);
    h.getController().stopCameraMotion();
    expect(h.getZVarWrites()).toEqual([]);

    flushSync(() => {
      vi.advanceTimersByTime(CAMERA_SETTLE_MS);
    });
    expect(h.getZVarWrites()).toEqual([String(midZoom)]);
    expect(h.getController().camera.z).toBe(midZoom);
    expect(h.onMovingChange).toHaveBeenLastCalledWith(false);
  });

  it("defers --z during Safari gesture pinch and commits immediately on gestureend", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const h = mountCameraController();
    const dispatchGesture = (type: string, scale: number) => {
      const event = new Event(type, { cancelable: true }) as Event & { scale: number; clientX: number; clientY: number };
      event.scale = scale;
      event.clientX = 400;
      event.clientY = 300;
      h.rootEl.dispatchEvent(event);
    };

    dispatchGesture("gesturestart", 1);
    dispatchGesture("gesturechange", 1.8);
    while (rafQueue.length > 0) flushSync(() => rafQueue.shift()!(16));
    dispatchGesture("gesturechange", 2.2);
    while (rafQueue.length > 0) flushSync(() => rafQueue.shift()!(32));

    expect(h.getZVarWrites()).toEqual([]);
    expect(h.zoomBtn.textContent).toBe("220%");

    flushSync(() => dispatchGesture("gestureend", 2.2));
    expect(h.getZVarWrites()).toEqual(["2.2"]);
    expect(h.getController().camera.z).toBe(2.2);
  });

  function mountWithFrames() {
    vi.useFakeTimers();
    const h = mountCameraController();
    h.rootEl.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800);
    window.dispatchEvent(new Event("resize"));
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent("wheel", { cancelable: true, ...init });
      const { metaKey = false, ctrlKey = false, clientX = 400, clientY = 300 } = init;
      // why: happy-dom drops the modifier keys and the pointer position from a WheelEvent.
      for (const [name, value] of Object.entries({ metaKey, ctrlKey, clientX, clientY })) Object.defineProperty(event, name, { value });
      h.rootEl.dispatchEvent(event);
    };
    const gesture = (type: string, scale: number) =>
      flushSync(() => h.rootEl.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale, clientX: 400, clientY: 300 })));
    const frame = () => flushSync(() => vi.advanceTimersByTime(16));
    return { ...h, wheel, gesture, frame, live: () => h.getController().cameraRef.current };
  }

  it("keeps a two-finger pan made during a Safari pinch", () => {
    const { gesture, wheel, live } = mountWithFrames();
    gesture("gesturestart", 1);
    wheel({ deltaX: 7 });
    gesture("gesturechange", 1);
    expect(live().x).toBe(-7);
    gesture("gesturechange", 2);
    const pinched = live();
    wheel({ deltaX: 30, deltaY: 50 });
    gesture("gesturechange", 2);
    expect(live()).toEqual({ x: pinched.x - 30, y: pinched.y - 50, z: 2 });
    gesture("gesturechange", 3);
    expect(live().z).toBeCloseTo(3, 9);
    wheel({ metaKey: true, deltaY: -20 });
    wheel({ ctrlKey: true, deltaY: -20 });
    expect(live().z).toBeCloseTo(3, 9);
    gesture("gestureend", 3);
    expect(live().z).toBeCloseTo(3, 9);
  });

  it("zooms with every tick of a fast ⌘-scroll on a trackpad", () => {
    const { wheel, frame, live } = mountWithFrames();
    let previous = live().z;
    for (const deltaY of [-4, -18, -52, -88, -61, -24, -6]) {
      wheel({ metaKey: true, deltaY });
      expect(live().z / previous).toBeCloseTo(Math.exp(Math.min(30, -deltaY) / 100), 9);
      previous = live().z;
      frame();
      expect(live().z).toBe(previous);
    }
  });

  it.each([
    { order: "large then small", ticks: [-52, -4], zoom: ZOOM_STEP ** 0.52 * Math.exp(0.04) },
    { order: "small then large", ticks: [-4, -52], zoom: Math.exp(0.04) * Math.exp(0.3) },
    { order: "large, small, large", ticks: [-52, -4, -52], zoom: ZOOM_STEP ** 0.52 * Math.exp(0.04) * Math.exp(0.3) },
  ])("keeps the whole ⌘-scroll when ticks share a frame: $order", ({ ticks, zoom }) => {
    const { wheel, frame, live } = mountWithFrames();
    for (const deltaY of ticks) wheel({ metaKey: true, deltaY });
    for (let i = 0; i < 60; i++) frame();
    expect(live().z).toBeCloseTo(zoom, 9);
    expect((400 - live().x) / live().z).toBeCloseTo(400, 0);
    expect((300 - live().y) / live().z).toBeCloseTo(300, 0);
  });

  it("does not jump when a small tick under a moved pointer joins a running zoom", () => {
    const { wheel, frame, live } = mountWithFrames();
    wheel({ metaKey: true, deltaY: -100 });
    frame();
    frame();
    const before = live();
    const world = { x: (700 - before.x) / before.z, y: (500 - before.y) / before.z };
    wheel({ metaKey: true, deltaY: -4, clientX: 700, clientY: 500 });
    expect(live()).toEqual(before);
    frame();
    expect(live().z).toBeGreaterThan(before.z);
    expect(live().z).toBeLessThan(ZOOM_STEP);
    expect(live().x + world.x * live().z).toBeCloseTo(700, 6);
    expect(live().y + world.y * live().z).toBeCloseTo(500, 6);
    for (let i = 0; i < 60; i++) frame();
    expect(live().z).toBeCloseTo(ZOOM_STEP * Math.exp(0.04), 9);
  });

  it("zooms directly with every pixel tick of a ⌘-scroll in Safari, however large", () => {
    vi.stubGlobal("GestureEvent", class {});
    const { wheel, live } = mountWithFrames();
    for (let i = 1; i <= 3; i++) {
      wheel({ metaKey: true, deltaY: -50 });
      expect(live().z).toBeCloseTo(Math.exp(0.3 * i), 9);
    }
  });

  it.each([
    { deltaMode: 1, deltaY: -3 },
    { deltaMode: 2, deltaY: -1 },
  ])("springs for a mouse notch in deltaMode $deltaMode in Safari", (notch) => {
    vi.stubGlobal("GestureEvent", class {});
    const { wheel, frame, live } = mountWithFrames();
    wheel({ metaKey: true, ...notch });
    expect(live().z).toBe(1);
    for (let i = 0; i < 60; i++) frame();
    expect(live().z).toBeCloseTo(ZOOM_STEP, 9);
  });

  it("zooms a mouse notch at once under reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { wheel, live } = mountWithFrames();
    wheel({ ctrlKey: true, deltaY: -1, deltaMode: 1 });
    expect(live().z).toBeCloseTo(Math.exp(0.16), 9);
  });

  it("keeps springing for a line-mode mouse notch right after a trackpad zoom", () => {
    const { wheel, frame, live } = mountWithFrames();
    wheel({ metaKey: true, deltaY: -4 });
    const before = live().z;
    wheel({ metaKey: true, deltaY: -3, deltaMode: 1 });
    expect(live().z).toBe(before);
    for (let i = 0; i < 60; i++) frame();
    expect(live().z / before).toBeCloseTo(ZOOM_STEP, 9);
  });

  it("still springs for a mouse wheel notch once the trackpad has stopped", () => {
    const { wheel, frame, live } = mountWithFrames();
    wheel({ metaKey: true, deltaY: -4 });
    flushSync(() => vi.advanceTimersByTime(WHEEL_LOCK_MS));
    wheel({ metaKey: true, deltaY: -100 });
    expect(live().z).toBeCloseTo(Math.exp(0.04 + 0.3), 9);
    flushSync(() => vi.advanceTimersByTime(WHEEL_LOCK_MS + 1));
    const before = live().z;
    wheel({ ctrlKey: true, deltaY: -100 });
    expect(live().z).toBe(before);
    for (let i = 0; i < 60; i++) frame();
    expect(live().z / before).toBeCloseTo(ZOOM_STEP, 3);
  });

  it("keeps Safari's back swipe off a pan from the screen edge, but leaves controls alone", () => {
    const h = mountCameraController();
    const link = h.rootEl.appendChild(document.createElement("a"));
    const touchAt = (target: Element, clientX: number) => {
      const event = Object.assign(new Event("touchstart", { bubbles: true, cancelable: true }), { touches: [{ clientX }] });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(touchAt(h.rootEl, 6)).toBe(true);
    expect(touchAt(h.rootEl, window.innerWidth - 6)).toBe(true);
    expect(touchAt(h.rootEl, window.innerWidth / 2)).toBe(false);
    expect(touchAt(link, 6)).toBe(false);
  });
});
