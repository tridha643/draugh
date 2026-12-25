import type { PointerEvent as ReactPointerEvent } from "react";
import { screenToWorld } from "../engine/camera";
import type { Point } from "../../../src/domain/geo";
import type { Gesture, GestureContext, PendingMove } from "./gestureTypes";
import type { DomJournal } from "../engine/gesture";
import type { FrameBatch } from "../engine/frameBatch";
import type { CanvasRefs, UseCanvasGesturesOptions } from "./canvasGestureOptions";
import type { CameraController } from "./useCameraController";
import type { FrameShortcutDrop } from "./useFrameShortcutDrop";
import type { GestureFeedback } from "./useGestureFeedback";
import type { StrokeHold } from "./useStrokeHold";

export interface GestureRuntime
  extends Omit<UseCanvasGesturesOptions, "refs" | "cameraController">,
    CanvasRefs,
    CameraController,
    FrameShortcutDrop,
    StrokeHold,
    GestureFeedback {
  readonly journal: DomJournal;
  readonly capturedPointerRef: React.RefObject<number | null>;
  readonly panFrame: FrameBatch;
  readonly pendingMoveRef: React.RefObject<PendingMove | null>;
  readonly flushMoveRef: React.RefObject<() => void>;
  readonly gestureFrame: FrameBatch;
  readonly touchesRef: React.RefObject<Map<number, Point>>;
  readonly touchStartRef: React.RefObject<Point>;
  readonly isDoubleTap: (id: string) => boolean;
  readonly capturePointer: (pointerId: number) => void;
  readonly beginGesture: (gesture: Gesture | null) => void;
  readonly markDragging: () => void;
}

export function pushLaser(run: GestureRuntime, screen: Point): void {
  run.laserRef.current?.push(screen.x, screen.y);
}

export function pointerWorld(run: GestureRuntime, event: ReactPointerEvent): Point {
  return screenToWorld(run.cameraRef.current, run.localPoint(event));
}

export function gestureContext(run: GestureRuntime): GestureContext {
  return {
    state: run.state,
    board: run.board,
    tool: run.tool,
    camera: run.cameraRef.current,
    worldEl: run.worldRef.current,
    journal: run.journal,
    frames: run.frames,
    targets: run.targets,
    selectedCards: run.selectedCards,
    selectedShapes: run.selectedShapes,
    anchorLayouts: run.sectionAnchors.anchorLayoutsRef.current,
    selection: run.selectionState,
    sectionAnchors: run.sectionAnchors,
    activeInk: run.activeInkRef.current,
    selectionOverlay: run.selectionOverlayRef.current,
    rig: run.rigRef.current,
    arrowPrefs: run.arrowPrefsRef.current,
    isDoubleTap: run.isDoubleTap,
    beginGesture: run.beginGesture,
    showSnap: run.showSnap,
    markDragging: run.markDragging,
    setTextDraft: run.setTextDraft,
    afterCreate: run.afterCreate,
    connectCards: run.connectCards,
    resolveAndPatchAnchor: run.sectionAnchors.resolveAndPatchAnchor,
  };
}
