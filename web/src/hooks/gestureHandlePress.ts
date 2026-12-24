import type { PointerEvent as ReactPointerEvent } from "react";
import type { NoteResizeEdge } from "../engine/notePlacement";
import type { RigHandle } from "../engine/rigHandles";
import { buildRigDomBindings } from "./rigDomBindings";
import { tryDoubleTapRigHandle } from "./rigDoubleTap";
import { buildNoteMoveGesture, buildNoteResizeGesture } from "./gestureNotes";
import { pointerWorld, type GestureRuntime } from "./gestureRuntime";

export function pressRigHandle(
  run: GestureRuntime,
  handle: RigHandle,
  event: ReactPointerEvent<SVGGElement>,
): void {
  const { state, tool, spaceHeld, capturePointer, beginGesture, isDoubleTap, setRigActive, worldRef } = run;
  const { selection, inkSelection } = run.selectionState;
  if (event.button !== 0 || tool !== "select" || spaceHeld) return;
  event.stopPropagation();
  event.preventDefault();
  capturePointer(event.pointerId);
  const present = state.present();
  if (
    !event.altKey && tryDoubleTapRigHandle(state.client.board, handle, present, selection, inkSelection, isDoubleTap, state.commitBoard)
  ) {
    return;
  }
  const world = pointerWorld(run, event);
  const base = run.sectionAnchors.resolvedBoard;
  const dom = buildRigDomBindings(worldRef.current, base, selection, inkSelection);
  beginGesture({
    kind: "rig",
    handle,
    insertPoint: event.altKey,
    origin: world,
    base,
    cardIds: selection,
    inkIds: inkSelection,
    result: null,
    dom,
  });
  setRigActive(handle);
}

export function pressNoteHead(
  run: GestureRuntime,
  id: string,
  event: ReactPointerEvent<HTMLDivElement>,
): void {
  const { targets, spaceHeld, capturePointer, beginGesture, worldRef } = run;
  if (event.button !== 0 || spaceHeld) return;
  const gesture = buildNoteMoveGesture(
    run.sectionAnchors.resolvedBoard,
    targets,
    worldRef.current,
    id,
    pointerWorld(run, event),
    event.shiftKey,
  );
  if (!gesture) return;
  event.preventDefault();
  capturePointer(event.pointerId);
  beginGesture(gesture);
}

export function pressNoteResize(
  run: GestureRuntime,
  id: string,
  edge: NoteResizeEdge,
  event: ReactPointerEvent<HTMLDivElement>,
): void {
  const { state, spaceHeld, capturePointer, beginGesture, worldRef } = run;
  if (event.button !== 0 || spaceHeld) return;
  const gesture = buildNoteResizeGesture(
    state.present(),
    worldRef.current,
    id,
    edge,
    pointerWorld(run, event),
  );
  if (!gesture) return;
  event.preventDefault();
  event.stopPropagation();
  capturePointer(event.pointerId);
  beginGesture(gesture);
}
