import { useEffect, useMemo, useRef, useState } from "react";
import { createFrameBatch } from "../engine/frameBatch";
import { createDomJournal } from "../engine/gesture";
import type { Point } from "../../../src/domain/geo";
import { ANIMATION_FRAMES } from "./animationFrames";
import { INSTANT_GESTURES, type Gesture, type PendingMove } from "./gestureTypes";
import type { UseCanvasGesturesOptions } from "./canvasGestureOptions";
import { useDoubleTap } from "./useDoubleTap";
import { useFrameShortcutDrop } from "./useFrameShortcutDrop";
import { useGestureFeedback } from "./useGestureFeedback";
import { useStrokeHold } from "./useStrokeHold";
import type { GestureRuntime } from "./gestureRuntime";

function draggedCards(gesture: Gesture | null): ReadonlySet<string> {
  if (gesture?.kind === "move") return gesture.ids;
  if (gesture?.kind === "rig") return gesture.cardIds;
  return new Set();
}

export function useGestureRuntime(options: UseCanvasGesturesOptions): GestureRuntime {
  const { refs, cameraController, ...rest } = options;
  const { state, gestureRef, onGestureInteractingChange } = options;
  const { rootRef, activeInkRef } = refs;
  const { cameraRef, applyCamera } = cameraController;

  const [journal] = useState(createDomJournal);
  const shortcutDrop = useFrameShortcutDrop(journal);
  const strokeHold = useStrokeHold(cameraRef, activeInkRef);
  const capturedPointerRef = useRef<number | null>(null);
  const feedback = useGestureFeedback();

  const panFrame = useMemo(
    () => createFrameBatch(ANIMATION_FRAMES, () => applyCamera(cameraRef.current, false)),
    [applyCamera, cameraRef],
  );
  useEffect(() => panFrame.cancel, [panFrame]);

  const pendingMoveRef = useRef<PendingMove | null>(null);
  const flushMoveRef = useRef<() => void>(() => {});
  const [gestureFrame] = useState(() =>
    createFrameBatch(ANIMATION_FRAMES, () => flushMoveRef.current()),
  );
  useEffect(() => gestureFrame.cancel, [gestureFrame]);

  const touchesRef = useRef(new Map<number, Point>());
  const touchStartRef = useRef<Point>({ x: 0, y: 0 });
  const isDoubleTap = useDoubleTap();

  const capturePointer = (pointerId: number): void => {
    rootRef.current?.setPointerCapture(pointerId);
    capturedPointerRef.current = pointerId;
  };

  const beginGesture = (gesture: Gesture | null): void => {
    strokeHold.cancelHold();
    if (gesture?.kind === "move") shortcutDrop.measureShortcut();
    gestureRef.current = gesture;
    onGestureInteractingChange(gesture !== null && INSTANT_GESTURES.has(gesture.kind));
    const root = rootRef.current;
    if (root) {
      delete root.dataset.dragging;
      if (gesture) root.dataset.gesture = gesture.kind;
      else delete root.dataset.gesture;
    }
    state.draggingRef.current = draggedCards(gesture);
  };

  const markDragging = (): void => {
    if (rootRef.current) rootRef.current.dataset.dragging = "";
    onGestureInteractingChange(true);
  };

  return {
    ...rest,
    ...refs,
    ...cameraController,
    ...shortcutDrop,
    ...strokeHold,
    ...feedback,
    journal,
    capturedPointerRef,
    panFrame,
    pendingMoveRef,
    flushMoveRef,
    gestureFrame,
    touchesRef,
    touchStartRef,
    isDoubleTap,
    capturePointer,
    beginGesture,
    markDragging,
  };
}
