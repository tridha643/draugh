// @vitest-environment happy-dom
import { createElement, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MinimapHandle } from "../components/Minimap";
import { IDENTITY, type Camera } from "../engine/camera";
import type { Board } from "../types";
import { CAMERA_SETTLE_MS } from "./canvasHelpers";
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

describe("useCameraController zoom DOM updates", () => {
  it("defers inherited --z writes across continuous pinch/wheel zoom and commits once on settle", () => {
    vi.useFakeTimers();
    const h = mountCameraController();

    // Simulate a large continuous zoom sweep (1.0 -> 0.25 -> 2.4) that would previously trigger many --z writes.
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

    // Mid-gesture: transform, liveZoom, minimap, and zoom readout all update live, with 0 --z style writes.
    expect(h.getZVarWrites()).toEqual([]);
    expect(h.worldEl.style.transform).toContain("scale(2.4)");
    expect(h.getController().liveZoom.get()).toBe(2.4);
    expect(h.zoomBtn.textContent).toBe("240%");
    expect(h.syncCamera).toHaveBeenCalledTimes(steps.length);
    expect(h.onMovingChange).toHaveBeenLastCalledWith(true);

    // After settle idle window: --z is written exactly once with the settled zoom and React state catches up.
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

    // Run rAF ticks until the spring settles.
    let now = 0;
    let ticks = 0;
    while (rafQueue.length > 0 && ticks < 200) {
      const cb = rafQueue.shift()!;
      now += 16;
      ticks++;
      flushSync(() => cb(now));
      if (rafQueue.length > 0) {
        // Still in flight: 0 --z writes!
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

    // Advance two mid-flight frames, then interrupt (as pointerdown does).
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
});
