import type { PointerEvent as ReactPointerEvent } from "react";
import { cancelGesture } from "../engine/gesture";
import { autoGrow } from "../primitives/MarkNote";
import { NO_HITS } from "./emptyCollections";
import type { GestureRuntime } from "./gestureRuntime";

export function abortGesture(run: GestureRuntime): boolean {
  const {
    state,
    journal,
    gestureRef,
    pendingMoveRef,
    capturedPointerRef,
    panFrame,
    gestureFrame,
    beginGesture,
    showSnap,
    setRigActive,
    rootRef,
    activeInkRef,
    selectionOverlayRef,
    rigRef,
    cameraRef,
    applyCamera,
  } = run;
  const { restoreSelectionSnapshot } = run.selectionState;
  const gesture = gestureRef.current;
  if (!gesture) return false;
  pendingMoveRef.current = null;
  gestureFrame.cancel();
  beginGesture(null);
  cancelGesture(gesture.kind, {
    journal,
    settleCamera: () => {
      panFrame.cancel();
      applyCamera(cameraRef.current, true);
    },
    clearDraft: () => {
      state.setDraft(null);
      activeInkRef.current?.setPreviewShapes(null);
    },
    clearInkDraft: () => {
      activeInkRef.current?.setDraft(null);
      activeInkRef.current?.setPreviewShapes(null);
    },
    clearOverlays: () => {
      const overlay = selectionOverlayRef.current;
      overlay?.setMarquee(null);
      overlay?.setLasso(null);
      overlay?.setFramePreview(null);
      overlay?.setGuides([]);
      showSnap(NO_HITS);
    },
    endRig: () => {
      rigRef.current?.setDragOffset(0, 0, false);
      rigRef.current?.setLive(null);
      setRigActive(null);
    },
    restoreSelection: () => {
      if (gesture.kind === "marquee") restoreSelectionSnapshot(gesture.prev);
    },
  });
  if (gesture.kind === "pan") gesture.swipe?.end(null);
  if (gesture.kind === "note-resize") {
    const textarea = gesture.el?.querySelector("textarea");
    if (textarea) autoGrow(textarea);
  }
  const pointerId = capturedPointerRef.current;
  capturedPointerRef.current = null;
  if (pointerId !== null && rootRef.current?.hasPointerCapture(pointerId)) {
    rootRef.current.releasePointerCapture(pointerId);
  }
  return true;
}

export function cancelPointer(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): void {
  const { touchesRef, gestureRef } = run;
  touchesRef.current.delete(event.pointerId);
  const gesture = gestureRef.current;
  if (!gesture || (gesture.kind === "pinch" && !gesture.ids.includes(event.pointerId))) return;
  abortGesture(run);
}
