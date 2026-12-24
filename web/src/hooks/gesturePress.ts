import type { PointerEvent as ReactPointerEvent } from "react";
import { screenToWorld } from "../engine/camera";
import { bucketFill } from "../engine/bucketFill";
import { eraseAt } from "../engine/eraseInk";
import { resolveBoardInk } from "../engine/anchoredInk";
import type { Board, InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";
import { NO_NOTES } from "./emptyCollections";
import { startDrawGesture } from "./gestureDraw";
import { startSelectGesture } from "./gestureStart";
import { newId } from "./newIds";
import { ERASE_PX } from "./pointerThresholds";
import { visibleInk } from "./visibleInk";
import { gestureContext, type GestureRuntime } from "./gestureRuntime";
import { startPan, startPinch } from "./gesturePanPinch";
import { touchGrabsSelection } from "./gestureTouch";

function drawnInk(run: GestureRuntime, sourceBoard: Board): InkShape[] {
  const { anchorLayoutsRef } = run.sectionAnchors;
  const resolved = resolveBoardInk(
    sourceBoard.ink,
    sourceBoard.cards,
    anchorLayoutsRef.current,
    sourceBoard.frames,
  );
  return visibleInk({ ...sourceBoard, ink: resolved.ink }).filter(
    (shape) => !resolved.hiddenIds.has(shape.id),
  );
}

const pansOnPress = (run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): boolean =>
  event.button === 1 || event.button === 2 || run.spaceHeld || run.tool === "hand";

const pansBoard = (run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>, world: Point): boolean =>
  pansOnPress(run, event) ||
  (event.pointerType === "touch" && run.tool === "select" && !touchGrabsSelection(gestureContext(run), event.target, world, run.viewport.w));

function startsPinch(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>, screen: Point): boolean {
  if (event.pointerType !== "touch") return false;
  run.touchStartRef.current = screen;
  run.touchesRef.current.set(event.pointerId, screen);
  if (run.touchesRef.current.size === 1) return false;
  startPinch(run, event);
  return true;
}

function startTextDraft(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>, world: Point): void {
  event.preventDefault();
  if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
  run.setTextDraft({ key: newId("text"), x: world.x, y: world.y });
}

function startErase(run: GestureRuntime, world: Point): void {
  const { state, beginGesture, cameraRef } = run;
  const present = state.present();
  const visual = drawnInk(run, present);
  const result = eraseAt(present, world, ERASE_PX / cameraRef.current.z, { visual });
  state.setDraft(result);
  beginGesture({ kind: "erase", base: present, result, last: world, trail: [], visual });
}

function startLasso(run: GestureRuntime, world: Point): void {
  const { selectedEdge, setSelectedEdge, selection, setSelection, inkSelection, setInkSelection } = run.selectionState;
  if (selectedEdge !== null) setSelectedEdge(null);
  if (selection.size > 0) setSelection(new Set());
  if (inkSelection.size > 0) setInkSelection(new Set());
  run.beginGesture({ kind: "lasso", points: [world] });
}

function startToolGesture(
  run: GestureRuntime,
  event: ReactPointerEvent<HTMLDivElement>,
  world: Point,
  screen: Point,
): void {
  const { state, tool, beginGesture, startNote } = run;
  switch (tool) {
    case "select":
      return startSelectGesture(gestureContext(run), event, world);
    case "note":
      event.preventDefault();
      startNote(world, drawnInk(run, state.present()));
      return;
    case "text":
      return startTextDraft(run, event, world);
    case "erase":
      return startErase(run, world);
    case "bucket": {
      const present = state.present();
      state.commitBoard(bucketFill(present, world, drawnInk(run, present)));
      return;
    }
    case "laser":
      run.laserRef.current?.push(screen.x, screen.y);
      beginGesture({ kind: "laser" });
      return;
    case "lasso":
      return startLasso(run, world);
    case "frame":
      beginGesture({ kind: "frame-draw", origin: world });
      return;
    default:
      startDrawGesture(gestureContext(run), event, world);
  }
}

function dropSelectedNotes({ selectionState }: GestureRuntime): void {
  if (selectionState.selectedNotes.size > 0) selectionState.setSelectedNotes(NO_NOTES);
}

export function pressCanvas(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): void {
  const { diveId, tool, capturePointer, cameraRef, stopCameraMotion, localPoint } = run;
  if (diveId) return;
  const screen = localPoint(event);
  const swipe = run.cardSwipeRef.current?.(gestureContext(run), event, screen);
  const caughtFling = stopCameraMotion();
  if (startsPinch(run, event, screen)) return;
  if (!event.shiftKey) dropSelectedNotes(run);
  const world = screenToWorld(cameraRef.current, screen);
  const isPanning = !!swipe || pansBoard(run, event, world);
  if (isPanning || tool !== "text") capturePointer(event.pointerId);
  if (isPanning) startPan(run, event, screen, caughtFling ? undefined : world, swipe);
  else startToolGesture(run, event, world, screen);
}
