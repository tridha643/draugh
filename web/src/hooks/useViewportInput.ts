import { useEffect } from "react";
import { cardSandboxOrigin, sandboxOrigin } from "../engine/server-sync/cardUrls";
import { findTrustedSourceFrame } from "../engine/frameTrust";
import { parseBridgeMessage } from "../engine/bridge";
import {
  frameToHostPoint,
  gestureCamera,
  type Camera,
  type Viewport,
  type WheelInput,
} from "../engine/camera";
import type { ForwardedKey } from "../engine/forwardedInput";
import { createFrameBatch } from "../engine/frameBatch";
import type { WheelMomentum } from "../engine/wheelMomentum";
import type { Board } from "../types";
import type { Gesture } from "./gestureTypes";
import type { Point } from "../../../src/domain/geo";
import { ANIMATION_FRAMES } from "./animationFrames";
import { createCardWheel } from "./cardWheel";
import { pointInRoot, type RootRect } from "./rootRect";

type SafariGestureEvent = UIEvent & {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
};

interface UseViewportInputOptions {
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly rootRectRef: React.RefObject<RootRect>;
  readonly cameraRef: React.RefObject<Camera>;
  readonly gestureRef: React.RefObject<Gesture | null>;
  readonly minimapWheelRef: React.RefObject<(event: WheelEvent) => void>;
  readonly setViewport: (viewport: Viewport) => void;
  readonly getPresentBoard: () => Board;
  readonly applyCamera: (raw: Camera, immediateCommit: boolean | "hold") => void;
  readonly cancelCameraMotion: () => boolean;
  readonly wheelCamera: (input: WheelInput, schedule: () => void) => void;
  readonly wheelMomentum: WheelMomentum;
}

function parseForwardedInput(data: unknown) {
  const message = parseBridgeMessage(data);
  return message?.kind === "wheel" || message?.kind === "gesture" || message?.kind === "key" ? message : null;
}

function boardSandboxOrigin(board: Board): string {
  const firstCard = board.cards[0];
  return firstCard ? cardSandboxOrigin(firstCard) : sandboxOrigin();
}

function dispatchForwardedKey({ phase, key, code, metaKey, ctrlKey, shiftKey, altKey }: ForwardedKey): void {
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
}

const BACK_SWIPE_EDGE_PX = 24;

// why: Safari turns a drag from the screen edge into Back or Forward, which would leave the Board halfway through a pan.
function keepPanFromEdge(event: TouchEvent): void {
  const touch = event.touches[0];
  const control = event.target instanceof Element && event.target.closest("button, a, summary, label, input, textarea, select, video, [contenteditable]");
  if (!touch || control) return;
  if (touch.clientX < BACK_SWIPE_EDGE_PX || touch.clientX > window.innerWidth - BACK_SWIPE_EDGE_PX) event.preventDefault();
}

export function useViewportInput(options: UseViewportInputOptions): void {
  const {
    rootRef,
    rootRectRef,
    cameraRef,
    gestureRef,
    minimapWheelRef,
    setViewport,
    getPresentBoard,
    applyCamera,
    cancelCameraMotion,
    wheelCamera,
    wheelMomentum,
  } = options;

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

    const handleCardWheel = createCardWheel(cameraRef, rootRectRef);
    const wheelFrame = createFrameBatch(ANIMATION_FRAMES, () => applyCamera(cameraRef.current, false));
    let safariPinch: { start: Camera; readonly anchor: Point; startScale: number; scale: number } | null = null;

    const steerCamera = ({ deltaX, deltaY, deltaMode, ctrlKey }: Omit<WheelInput, "x" | "y">, metaKey: boolean, anchor: Point): void => {
      const isSafariPinchEcho = (ctrlKey || metaKey) && safariPinch !== null;
      if (isSafariPinchEcho) return;
      wheelCamera({ deltaX, deltaY, deltaMode, ctrlKey, metaKey, ...anchor }, wheelFrame.schedule);
      // why: Safari can send two-finger pans during a pinch, and the next pinch event would undo them.
      if (safariPinch) {
        safariPinch.start = cameraRef.current;
        safariPinch.startScale = safariPinch.scale;
      }
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const tick = wheelMomentum.read(event, event.timeStamp);
      if (tick === "ignored" || handleCardWheel(event, tick.metaKey)) return;
      steerCamera(event, tick.metaKey, pointInRoot(rootRectRef.current, event.clientX, event.clientY));
    };

    const onGesture = (phase: "start" | "change" | "end", scale: number, anchor: Point): void => {
      if (phase === "start") {
        // why: iOS sends gesture events and pointer events for one touch pinch.
        if (gestureRef.current) return;
        cancelCameraMotion();
        safariPinch = { start: cameraRef.current, anchor, startScale: 1, scale: 1 };
        return;
      }
      if (!safariPinch) return;
      safariPinch.scale = scale;
      cameraRef.current = gestureCamera(safariPinch.start, safariPinch.anchor, scale / safariPinch.startScale);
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
        onGesture(
          phase,
          gestureEvent.scale,
          pointInRoot(rootRectRef.current, gestureEvent.clientX, gestureEvent.clientY),
        );
      };

    const gestureListeners = (["start", "change", "end"] as const).map(
      (phase) => [`gesture${phase}`, makeGestureListener(phase)] as const,
    );

    const onFrameMessage = (event: MessageEvent): void => {
      const message = parseForwardedInput(event.data);
      if (!message) return;
      const iframe = findTrustedSourceFrame(
        event,
        root.querySelectorAll("iframe"),
        boardSandboxOrigin(getPresentBoard()),
      );
      if (!iframe) return;
      if (message.kind === "key") {
        dispatchForwardedKey(message);
        return;
      }
      const hostPoint = frameToHostPoint(
        iframe.getBoundingClientRect(),
        { w: iframe.clientWidth, h: iframe.clientHeight },
        { x: message.clientX, y: message.clientY },
      );
      const anchor = pointInRoot(rootRectRef.current, hostPoint.x, hostPoint.y);
      if (message.kind === "gesture") {
        onGesture(message.phase, message.scale, anchor);
        return;
      }
      const tick = wheelMomentum.read(message, performance.now());
      if (tick !== "ignored") steerCamera(message, tick.metaKey, anchor);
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
    root.addEventListener("touchstart", keepPanFromEdge, { passive: false });
    for (const [type, handler] of gestureListeners) {
      root.addEventListener(type, handler, { passive: false });
    }
    window.addEventListener("message", onFrameMessage);
    window.addEventListener("resize", syncRect);

    return () => {
      wheelFrame.cancel();
      resizeObserver.disconnect();
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("touchstart", keepPanFromEdge);
      for (const [type, handler] of gestureListeners) {
        root.removeEventListener(type, handler);
      }
      window.removeEventListener("message", onFrameMessage);
      window.removeEventListener("resize", syncRect);
    };
  }, [applyCamera, cancelCameraMotion, gestureRef, rootRef, wheelCamera, wheelMomentum]);
}
