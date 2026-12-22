import { useCallback, useEffect, useRef, useState } from "react";
import type { MinimapHandle } from "../components/Minimap";
import { prefersReducedMotion } from "../components/motion";
import { cardSandboxOrigin, sandboxOrigin } from "../engine/server-sync/cardUrls";
import { findTrustedSourceFrame } from "../engine/frameTrust";
import { parseBridgeMessage } from "../engine/bridge";
import {
  applyWheel,
  cameraTransform,
  fitBounds,
  frameToHostPoint,
  gestureCamera,
  IDENTITY,
  isDiscreteWheel,
  resetZoom,
  screenToWorld,
  snapCameraToDpr,
  wheelZoomFactor,
  zoomStep,
  type Camera,
  type Viewport,
  type ViewportInsets,
  type WheelInput,
} from "../engine/camera";
import {
  GLIDE_OMEGA_KEY,
  retargetZoomSpring,
  stepPanInertia,
  stepSpringCamera,
  stepZoomSpring,
  ZERO_GLIDE_VELOCITY,
  type GlideVelocity,
  type PanVelocity,
  type ZoomSpring,
} from "../engine/cameraMotion";
import { hasScrollRoom, resolveWheelTarget, type WheelLockState } from "../engine/wheelTarget";
import { loadSavedCamera, saveCamera } from "../engine/savedCamera";
import { createFrameBatch } from "../engine/frameBatch";
import { normalizeRect } from "../engine/planeGeometry";
import { createLiveZoom, type LiveZoom } from "../engine/liveZoom";
import { DRAWER_MAX_PX } from "../engine/workspace";
import { cardScrollState, LOD_ZOOM, scrollCard } from "../primitives/ArtifactCard";
import type { Board } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { ANIMATION_FRAMES } from "./animationFrames";
import { boardBounds } from "./boardBounds";
import { ACTIVITY_INSET_PX, CAMERA_SAVE_MS, CAMERA_SETTLE_MS, SIDEBAR_INSET_PX } from "./canvasHelpers";
import type { Gesture } from "./gestureTypes";

export type CameraMotion =
  | {
      readonly kind: "glide";
      readonly target: Camera;
      readonly velocity: GlideVelocity;
      readonly omega: number;
    }
  | { readonly kind: "zoom"; readonly spring: ZoomSpring }
  | { readonly kind: "inertia"; readonly velocity: PanVelocity };

export interface RootRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface UseCameraControllerOptions {
  readonly boardId: string;
  readonly sidebarOpen: boolean;
  readonly activityOpen: boolean;
  readonly timelineOpen: boolean;
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly minimapRef: React.RefObject<MinimapHandle | null>;
  readonly zoomTextRef: React.RefObject<HTMLButtonElement | null>;
  readonly gestureRef: React.RefObject<Gesture | null>;
  readonly onCameraMovingChange: (moving: boolean) => void;
  readonly setInstantUi: (instant: boolean) => void;
  readonly getPresentBoard: () => Board;
}

export interface CameraController {
  readonly camera: Camera;
  readonly cameraRef: React.MutableRefObject<Camera>;
  readonly viewport: Viewport;
  readonly rootRectRef: React.MutableRefObject<RootRect>;
  readonly chromeInsetsRef: React.MutableRefObject<ViewportInsets>;
  readonly liveZoom: LiveZoom;
  readonly applyCamera: (raw: Camera, immediateCommit: boolean | "hold") => void;
  readonly glideCamera: (rawTarget: Camera, omega?: number) => void;
  readonly stopCameraMotion: () => void;
  readonly runCameraMotion: (motion: CameraMotion) => void;
  readonly flightBase: () => Camera;
  readonly fit: () => void;
  readonly glideToBounds: (bounds: Bounds, pad?: number, omega?: number) => void;
  readonly snapToBounds: (bounds: Bounds, pad?: number) => void;
  readonly restoreCamera: (board: Board) => void;
  readonly revealFrame: (frame: Bounds) => void;
  readonly viewportWorld: () => Bounds;
  readonly viewCenter: () => Point;
  readonly localPoint: (event: { clientX: number; clientY: number }) => Point;
  readonly onMinimapCamera: (camera: Camera, commit: boolean) => void;
  readonly onMinimapWheel: (event: WheelEvent) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomReset: () => void;
}

type SafariGestureEvent = UIEvent & {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
};

export function useCameraController(options: UseCameraControllerOptions): CameraController {
  const {
    boardId,
    sidebarOpen,
    activityOpen,
    timelineOpen,
    rootRef,
    worldRef,
    minimapRef,
    zoomTextRef,
    gestureRef,
    onCameraMovingChange,
    setInstantUi,
    getPresentBoard,
  } = options;

  const rootRectRef = useRef<RootRect>({
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const [viewport, setViewport] = useState<Viewport>(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const [camera, setCameraState] = useState<Camera>(IDENTITY);
  const cameraRef = useRef<Camera>(IDENTITY);
  const cameraSettleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraRestoredRef = useRef(false);
  const [liveZoom] = useState(() => createLiveZoom(IDENTITY.z));

  const lastWrittenZRef = useRef<number>(IDENTITY.z);
  const lastZoomPctRef = useRef<number>(Math.round(IDENTITY.z * 100));

  const flushCameraDom = useCallback(
    (nextCamera: Camera, commitZoomVar: boolean) => {
      const world = worldRef.current;
      if (world) {
        world.style.transform = cameraTransform(nextCamera);
        if (commitZoomVar && nextCamera.z !== lastWrittenZRef.current) {
          world.style.setProperty("--z", String(nextCamera.z));
          lastWrittenZRef.current = nextCamera.z;
        }
      }
      liveZoom.set(nextCamera.z);
      minimapRef.current?.syncCamera(nextCamera);
      const zoomButton = zoomTextRef.current;
      if (zoomButton) {
        const percent = Math.round(nextCamera.z * 100);
        if (percent !== lastZoomPctRef.current) {
          lastZoomPctRef.current = percent;
          zoomButton.textContent = `${percent}%`;
        }
      }
    },
    [liveZoom, minimapRef, worldRef, zoomTextRef],
  );

  const applyCamera = useCallback(
    (raw: Camera, immediateCommit: boolean | "hold") => {
      const next =
        immediateCommit === true ? snapCameraToDpr(raw, window.devicePixelRatio || 1) : raw;
      cameraRef.current = next;
      flushCameraDom(next, immediateCommit === true);

      if (cameraRestoredRef.current) {
        if (cameraSaveRef.current !== null) clearTimeout(cameraSaveRef.current);
        cameraSaveRef.current = setTimeout(() => {
          cameraSaveRef.current = null;
          saveCamera(cameraRef.current, boardId);
        }, CAMERA_SAVE_MS);
      }

      if (immediateCommit === "hold") {
        if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
        cameraSettleRef.current = null;
        onCameraMovingChange(true);
        return;
      }

      if (immediateCommit) {
        if (cameraSettleRef.current !== null) {
          clearTimeout(cameraSettleRef.current);
          cameraSettleRef.current = null;
        }
        onCameraMovingChange(false);
        setCameraState(next);
        return;
      }

      onCameraMovingChange(true);
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
      cameraSettleRef.current = setTimeout(() => {
        cameraSettleRef.current = null;
        const settled = snapCameraToDpr(cameraRef.current, window.devicePixelRatio || 1);
        cameraRef.current = settled;
        flushCameraDom(settled, true);
        onCameraMovingChange(false);
        setCameraState(settled);
      }, CAMERA_SETTLE_MS);
    },
    [boardId, flushCameraDom, onCameraMovingChange],
  );

  useEffect(() => {
    const flushCameraSave = (): void => {
      if (cameraSaveRef.current === null) return;
      clearTimeout(cameraSaveRef.current);
      cameraSaveRef.current = null;
      saveCamera(cameraRef.current, boardId);
    };
    window.addEventListener("pagehide", flushCameraSave);
    return () => {
      window.removeEventListener("pagehide", flushCameraSave);
      flushCameraSave();
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
    };
  }, [boardId]);

  const motionRef = useRef<CameraMotion | null>(null);
  const motionFrameRef = useRef<number | null>(null);
  const motionLastRef = useRef<number | null>(null);

  const cancelCameraMotion = useCallback((): boolean => {
    const active = motionRef.current !== null || motionFrameRef.current !== null;
    motionRef.current = null;
    motionLastRef.current = null;
    if (motionFrameRef.current !== null) {
      cancelAnimationFrame(motionFrameRef.current);
      motionFrameRef.current = null;
    }
    return active;
  }, []);

  const stopCameraMotion = useCallback(() => {
    if (cancelCameraMotion()) {
      applyCamera(cameraRef.current, false);
    }
  }, [applyCamera, cancelCameraMotion]);
  useEffect(() => () => { cancelCameraMotion(); }, [cancelCameraMotion]);

  const stepMotion = useCallback(
    (
      motion: CameraMotion,
      dtMs: number,
    ): { readonly camera: Camera; readonly next: CameraMotion; readonly settled: boolean } => {
      if (motion.kind === "zoom") {
        const result = stepZoomSpring(motion.spring, dtMs / 1000);
        return {
          camera: result.camera,
          next: { kind: "zoom", spring: result.spring },
          settled: result.settled,
        };
      }
      if (motion.kind === "inertia") {
        const result = stepPanInertia(cameraRef.current, motion.velocity, dtMs);
        return {
          camera: result.camera,
          next: { kind: "inertia", velocity: result.velocity },
          settled: result.settled,
        };
      }
      const view = { w: rootRectRef.current.width, h: rootRectRef.current.height };
      const result = stepSpringCamera(
        cameraRef.current,
        motion.velocity,
        motion.target,
        view,
        dtMs / 1000,
        motion.omega,
      );
      return {
        camera: result.camera,
        next: { ...motion, velocity: result.velocity },
        settled: result.settled,
      };
    },
    [],
  );

  const runCameraMotion = useCallback(
    (motion: CameraMotion): void => {
      motionRef.current = motion;
      onCameraMovingChange(true);
      if (motionFrameRef.current !== null) return;
      const tick = (now: number): void => {
        const current = motionRef.current;
        if (!current) {
          cancelCameraMotion();
          return;
        }
        if (gestureRef.current) {
          stopCameraMotion();
          return;
        }
        const dtMs = motionLastRef.current === null ? 1000 / 60 : now - motionLastRef.current;
        motionLastRef.current = now;
        const { camera: next, next: rest, settled } = stepMotion(current, dtMs);
        applyCamera(next, settled ? true : "hold");
        if (settled) {
          cancelCameraMotion();
          return;
        }
        motionRef.current = rest;
        motionFrameRef.current = requestAnimationFrame(tick);
      };
      motionFrameRef.current = requestAnimationFrame(tick);
    },
    [applyCamera, cancelCameraMotion, gestureRef, onCameraMovingChange, stepMotion, stopCameraMotion],
  );

  const glideCamera = useCallback(
    (rawTarget: Camera, omega = GLIDE_OMEGA_KEY): void => {
      const target = snapCameraToDpr(rawTarget, window.devicePixelRatio || 1);
      if (prefersReducedMotion()) {
        cancelCameraMotion();
        applyCamera(target, true);
        return;
      }
      const previous = motionRef.current;
      const velocity = previous?.kind === "glide" ? previous.velocity : ZERO_GLIDE_VELOCITY;
      runCameraMotion({ kind: "glide", target, velocity, omega });
    },
    [applyCamera, cancelCameraMotion, runCameraMotion],
  );

  const flightBase = useCallback((): Camera => {
    const current = motionRef.current;
    return current?.kind === "glide" ? current.target : cameraRef.current;
  }, []);

  const wheelCamera = useCallback(
    (input: WheelInput, schedule: () => void): void => {
      if ((input.ctrlKey || input.metaKey) && isDiscreteWheel(input) && !prefersReducedMotion()) {
        const current = motionRef.current;
        const existingSpring = current?.kind === "zoom" ? current.spring : null;
        const spring = retargetZoomSpring(
          cameraRef.current,
          existingSpring,
          { x: input.x, y: input.y },
          wheelZoomFactor(input),
        );
        runCameraMotion({ kind: "zoom", spring });
        return;
      }
      cancelCameraMotion();
      cameraRef.current = applyWheel(cameraRef.current, input);
      schedule();
    },
    [cancelCameraMotion, runCameraMotion],
  );

  const chromeInsetsRef = useRef<ViewportInsets>({});
  chromeInsetsRef.current = {
    left: sidebarOpen && viewport.w > DRAWER_MAX_PX ? SIDEBAR_INSET_PX : 0,
    right: (activityOpen || timelineOpen) && viewport.w > 760 ? ACTIVITY_INSET_PX : 0,
  };

  const snapToBounds = useCallback(
    (bounds: Bounds, pad?: number) => {
      const rect = rootRectRef.current;
      if (rect.width <= 0 || rect.height <= 0) return;
      applyCamera(
        fitBounds(bounds, { w: rect.width, h: rect.height }, pad, 1, chromeInsetsRef.current),
        true,
      );
    },
    [applyCamera],
  );

  const glideToBounds = useCallback(
    (bounds: Bounds, pad?: number, omega?: number) => {
      const rect = rootRectRef.current;
      if (rect.width <= 0 || rect.height <= 0) return;
      glideCamera(
        fitBounds(bounds, { w: rect.width, h: rect.height }, pad, 1, chromeInsetsRef.current),
        omega,
      );
    },
    [glideCamera],
  );

  const fitTo = useCallback(
    (board: Board) => {
      const bounds = boardBounds(board);
      if (bounds) snapToBounds(bounds);
    },
    [snapToBounds],
  );

  const restoreCamera = useCallback(
    (board: Board) => {
      const saved = loadSavedCamera(boardId);
      if (saved) applyCamera(saved, true);
      else fitTo(board);
      cameraRestoredRef.current = true;
    },
    [applyCamera, boardId, fitTo],
  );

  const viewportWorld = useCallback((): Bounds => {
    const rect = rootRectRef.current;
    return normalizeRect(
      screenToWorld(cameraRef.current, { x: 0, y: 0 }),
      screenToWorld(cameraRef.current, { x: rect.width, y: rect.height }),
    );
  }, []);

  const viewCenter = useCallback((): Point => {
    const view = viewportWorld();
    return { x: view.x + view.w / 2, y: view.y + view.h / 2 };
  }, [viewportWorld]);

  const localPoint = useCallback((event: { clientX: number; clientY: number }): Point => {
    const rect = rootRectRef.current;
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, []);

  const revealFrame = useCallback(
    (frame: Bounds) => {
      const view = viewportWorld();
      const inView =
        frame.x >= view.x &&
        frame.y >= view.y &&
        frame.x + frame.w <= view.x + view.w &&
        frame.y + frame.h <= view.y + view.h;
      if (inView) return;
      const rect = rootRectRef.current;
      const zoom = cameraRef.current.z;
      glideCamera({
        z: zoom,
        x: rect.width / 2 - (frame.x + frame.w / 2) * zoom,
        y: rect.height / 2 - (frame.y + frame.h / 2) * zoom,
      });
    },
    [glideCamera, viewportWorld],
  );

  const fit = useCallback(() => {
    const bounds = boardBounds(getPresentBoard());
    if (bounds) glideToBounds(bounds);
  }, [getPresentBoard, glideToBounds]);

  const minimapWheelRef = useRef<(event: WheelEvent) => void>(() => undefined);
  const onMinimapWheel = useCallback((event: WheelEvent) => minimapWheelRef.current(event), []);

  const onMinimapCamera = useCallback(
    (nextCamera: Camera, commit: boolean) => {
      cancelCameraMotion();
      applyCamera(nextCamera, commit || "hold");
    },
    [applyCamera, cancelCameraMotion],
  );

  const onZoomIn = useCallback(() => {
    setInstantUi(false);
    glideCamera(zoomStep(flightBase(), viewportRef.current, 1));
  }, [flightBase, glideCamera, setInstantUi]);

  const onZoomOut = useCallback(() => {
    setInstantUi(false);
    glideCamera(zoomStep(flightBase(), viewportRef.current, -1));
  }, [flightBase, glideCamera, setInstantUi]);

  const onZoomReset = useCallback(() => {
    setInstantUi(false);
    glideCamera(resetZoom(flightBase(), viewportRef.current));
  }, [flightBase, glideCamera, setInstantUi]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const syncRect = (): void => {
      const rect = root.getBoundingClientRect();
      rootRectRef.current = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    };
    syncRect();

    const resizeObserver = new ResizeObserver(([entry]) => {
      if (!entry) return;
      syncRect();
      setViewport({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    resizeObserver.observe(root);

    let wheelLock: WheelLockState = { target: null, at: 0 };
    const wheelFrame = createFrameBatch(ANIMATION_FRAMES, () => applyCamera(cameraRef.current, false));
    let safariPinch: { readonly start: Camera; readonly anchor: Point } | null = null;

    const toLocal = (clientX: number, clientY: number): Point => ({
      x: clientX - rootRectRef.current.left,
      y: clientY - rootRectRef.current.top,
    });

    const handleCardWheel = (event: WheelEvent): boolean => {
      const zoom = cameraRef.current.z;
      if (event.ctrlKey || event.metaKey || zoom < LOD_ZOOM) return false;
      const cardEl =
        event.target instanceof Element ? event.target.closest<HTMLElement>(".card[data-card-id]") : null;
      const cardId = cardEl?.dataset.cardId ?? null;
      const reader = cardEl?.querySelector<HTMLElement>(".card-body.x-post, .trace-card__scroll") ?? null;
      const room = readScrollRoom(reader, cardId);
      const scrollable = room !== undefined && hasScrollRoom(room.top, room.max, event.deltaY);
      const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
      const decision = resolveWheelTarget(wheelLock, event.timeStamp, { cardId, scrollable, vertical });
      wheelLock = decision.next;
      if (decision.target === "canvas") return false;
      if (event.deltaY !== 0) {
        const deltaPx = wheelDeltaPx(event.deltaY, event.deltaMode, rootRectRef.current.height);
        const deltaWorld = deltaPx / zoom;
        if (reader) {
          const maxScroll = reader.scrollHeight - reader.clientHeight;
          reader.scrollTop = Math.max(0, Math.min(maxScroll, reader.scrollTop + deltaWorld));
        } else {
          scrollCard(decision.target, deltaWorld);
        }
      }
      return true;
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const zooming = event.ctrlKey || event.metaKey;
      const isSafariPinchEcho = zooming && safariPinch !== null;
      if (isSafariPinchEcho) return;
      if (handleCardWheel(event)) return;
      const anchor = toLocal(event.clientX, event.clientY);
      wheelCamera(
        {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          ...anchor,
        },
        wheelFrame.schedule,
      );
    };

    const onGesture = (phase: "start" | "change" | "end", scale: number, anchor: Point): void => {
      if (phase === "start") {
        cancelCameraMotion();
        safariPinch = { start: cameraRef.current, anchor };
        return;
      }
      if (!safariPinch) return;
      cameraRef.current = gestureCamera(safariPinch.start, safariPinch.anchor, scale);
      if (phase === "end") {
        safariPinch = null;
        wheelFrame.cancel();
        applyCamera(cameraRef.current, true);
      } else {
        wheelFrame.schedule();
      }
    };

    const makeGestureListener =
      (phase: "start" | "change" | "end") =>
      (event: Event): void => {
        event.preventDefault();
        const gestureEvent = event as SafariGestureEvent;
        onGesture(phase, gestureEvent.scale, toLocal(gestureEvent.clientX, gestureEvent.clientY));
      };

    const gestureListeners = (["start", "change", "end"] as const).map(
      (phase) => [`gesture${phase}`, makeGestureListener(phase)] as const,
    );

    const onFrameMessage = (event: MessageEvent): void => {
      const message = parseBridgeMessage(event.data);
      if (message?.kind !== "wheel" && message?.kind !== "gesture" && message?.kind !== "key") {
        return;
      }
      const firstCard = getPresentBoard().cards[0];
      const expectedOrigin = firstCard ? cardSandboxOrigin(firstCard) : sandboxOrigin();
      const iframe = findTrustedSourceFrame(event, root.querySelectorAll("iframe"), expectedOrigin);
      if (!iframe) return;
      if (message.kind === "key") {
        const { phase, key, code, metaKey, ctrlKey, shiftKey, altKey } = message;
        window.dispatchEvent(
          new KeyboardEvent(phase === "down" ? "keydown" : "keyup", {
            key,
            code,
            metaKey,
            ctrlKey,
            shiftKey,
            altKey,
            cancelable: true,
          }),
        );
        return;
      }
      const hostPoint = frameToHostPoint(
        iframe.getBoundingClientRect(),
        { w: iframe.clientWidth, h: iframe.clientHeight },
        { x: message.clientX, y: message.clientY },
      );
      const anchor = toLocal(hostPoint.x, hostPoint.y);
      if (message.kind === "gesture") {
        onGesture(message.phase, message.scale, anchor);
        return;
      }
      if ((message.ctrlKey || message.metaKey) && safariPinch) return;
      wheelCamera(
        {
          deltaX: message.deltaX,
          deltaY: message.deltaY,
          deltaMode: message.deltaMode,
          ctrlKey: message.ctrlKey,
          metaKey: message.metaKey,
          ...anchor,
        },
        wheelFrame.schedule,
      );
    };

    minimapWheelRef.current = (event) => {
      const rect = rootRectRef.current;
      wheelCamera(
        {
          deltaX: 0,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: true,
          metaKey: false,
          x: rect.width / 2,
          y: rect.height / 2,
        },
        wheelFrame.schedule,
      );
    };

    root.addEventListener("wheel", onWheel, { passive: false });
    for (const [type, handler] of gestureListeners) {
      root.addEventListener(type, handler, { passive: false });
    }
    window.addEventListener("message", onFrameMessage);
    window.addEventListener("resize", syncRect);

    return () => {
      wheelFrame.cancel();
      resizeObserver.disconnect();
      root.removeEventListener("wheel", onWheel);
      for (const [type, handler] of gestureListeners) {
        root.removeEventListener(type, handler);
      }
      window.removeEventListener("message", onFrameMessage);
      window.removeEventListener("resize", syncRect);
    };
  }, [applyCamera, cancelCameraMotion, rootRef, wheelCamera]);

  return {
    camera,
    cameraRef,
    viewport,
    rootRectRef,
    chromeInsetsRef,
    liveZoom,
    applyCamera,
    glideCamera,
    stopCameraMotion,
    runCameraMotion,
    flightBase,
    fit,
    glideToBounds,
    snapToBounds,
    restoreCamera,
    revealFrame,
    viewportWorld,
    viewCenter,
    localPoint,
    onMinimapCamera,
    onMinimapWheel,
    onZoomIn,
    onZoomOut,
    onZoomReset,
  };
}

function readScrollRoom(
  reader: HTMLElement | null,
  cardId: string | null,
): { readonly top: number; readonly max: number } | undefined {
  if (reader) return { top: reader.scrollTop, max: reader.scrollHeight - reader.clientHeight };
  if (cardId === null) return undefined;
  return cardScrollState(cardId);
}

function wheelDeltaPx(deltaY: number, deltaMode: number, viewportHeight: number): number {
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * viewportHeight;
  return deltaY;
}
