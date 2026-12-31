import type { PointerEvent as ReactPointerEvent } from "react";
import { screenToWorld } from "../engine/camera";
import { normalizeRect } from "../engine/planeGeometry";
import type { Point } from "../../../src/domain/geo";
import { applyMarqueeFrame } from "./gestureAreaSelect";
import { applyDrawFrame } from "./gestureDraw";
import { applyEdgeBend } from "./gestureEdgeBend";
import { applyEraseFrame } from "./gestureErase";
import { applyFrameMove } from "./gestureFrames";
import { applyMoveFrame } from "./gestureMove";
import { applyRigFrame } from "./gestureRig";
import type { Gesture, PendingMove, GestureOf } from "./gestureTypes";
import { applyNoteMoveFrame, applyNoteResizeFrame } from "./gestureNotes";
import { gestureContext, pushLaser, type GestureRuntime } from "./gestureRuntime";
import { movePan, movePinch } from "./gesturePanPinch";
import { isOtherFinger, isTouchWobble } from "./gestureTouch";
import { markdownDropTarget } from "./markdownDropTarget";
import { updateIdleHover } from "./idleHover";

type GestureFrames = {
  readonly [K in Gesture["kind"]]: (run: GestureRuntime, gesture: GestureOf[K], move: PendingMove) => void;
};

const gestureFrames: GestureFrames = {
  pan: () => {},
  pinch: () => {},
  laser: () => {},
  "note-move": (run, gesture, { world, altKey }) =>
    applyNoteMoveFrame(
      gesture,
      world,
      altKey,
      run.cameraRef.current,
      run.journal,
      run.selectionOverlayRef.current,
      run.markDragging,
    ),
  "note-resize": (run, gesture, { world }) => applyNoteResizeFrame(gesture, world, run.journal),
  "edge-bend": (run, gesture, { world }) => applyEdgeBend(gestureContext(run), gesture, world),
  move: (run, gesture, { world, altKey }) => applyMoveFrame(gestureContext(run), gesture, world, altKey),
  "frame-move": (run, gesture, { world }) => applyFrameMove(gestureContext(run), gesture, world),
  "frame-draw": (run, gesture, { world }) =>
    run.selectionOverlayRef.current?.setFramePreview(normalizeRect(gesture.origin, world)),
  lasso: (run, gesture) => run.selectionOverlayRef.current?.setLasso(gesture.points),
  rig: (run, gesture, move) => applyRigFrame(gestureContext(run), gesture, move.world, move),
  marquee: (run, gesture, { world }) => applyMarqueeFrame(gestureContext(run), gesture, world),
  draw: (run, gesture, { world }) => applyDrawFrame(gestureContext(run), gesture, world),
  erase: (run, gesture) => applyEraseFrame(gestureContext(run), gesture),
};

const applyGestureFrame = <K extends Gesture["kind"]>(
  run: GestureRuntime,
  kind: K,
  gesture: GestureOf[K],
  move: PendingMove,
): void => gestureFrames[kind](run, gesture, move);

export function flushGestureMove(run: GestureRuntime): void {
  const { gestureRef, pendingMoveRef } = run;
  const gesture = gestureRef.current;
  const move = pendingMoveRef.current;
  pendingMoveRef.current = null;
  if (gesture && move) applyGestureFrame(run, gesture.kind, gesture, move);
}

function recordPoint(
  run: GestureRuntime,
  gesture: Gesture,
  event: ReactPointerEvent<HTMLDivElement>,
  world: Point,
  screen: Point,
): void {
  if (gesture.kind === "draw" && gesture.drawKind === "stroke") {
    gesture.points.push([world.x, world.y, event.pointerType === "pen" ? event.pressure : 0.5]);
    if (!gesture.highlighter && !gesture.recognize) run.trackHold(gesture, screen);
  } else if (gesture.kind === "lasso") {
    gesture.points.push(world);
  } else if (gesture.kind === "erase") {
    gesture.trail.push(world);
  }
}

export function trackPointer(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): void {
  const {
    gestureRef,
    touchesRef,
    pendingMoveRef,
    gestureFrame,
    trackShortcutHover,
    cameraRef,
    localPoint,
  } = run;
  const gesture = gestureRef.current;
  if (!gesture) return updateIdleHover(run, event);
  if (gesture.kind === "move") {
    trackShortcutHover(event);
    markdownDropTarget(run, gesture, event, true);
  }
  const screen = localPoint(event);
  if (event.pointerType === "touch" && touchesRef.current.has(event.pointerId)) {
    touchesRef.current.set(event.pointerId, screen);
  }
  if (gesture.kind === "pinch") return movePinch(run, gesture);
  if (isOtherFinger(gesture, event, touchesRef.current)) return;
  if (gesture.kind === "pan") return movePan(run, gesture, event, screen);
  if (isTouchWobble(gesture, event.pointerType, screen, run.touchStartRef.current)) return;
  if (gesture.kind === "laser") return pushLaser(run, screen);
  const world = screenToWorld(cameraRef.current, screen);
  recordPoint(run, gesture, event, world, screen);
  pendingMoveRef.current = { world, altKey: event.altKey, shiftKey: event.shiftKey };
  gestureFrame.schedule();
}
