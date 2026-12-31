import type { PointerEvent as ReactPointerEvent } from "react";
import { moveToFrame } from "../engine/frameShortcut";
import { contentHeights, heightKey } from "../primitives/liveCardFrames";
import { patchEdge } from "./edgePatch";
import { NO_HITS } from "./emptyCollections";
import { commitLassoGesture, commitMarqueeGesture } from "./gestureAreaSelect";
import { commitDrawGesture } from "./gestureDraw";
import { commitEraseGesture } from "./gestureErase";
import { commitFrameDrawGesture, commitFrameMoveGesture } from "./gestureFrames";
import { markdownDropTarget } from "./markdownDropTarget";
import { commitMoveGesture } from "./gestureMove";
import { commitRigGesture } from "./gestureRig";
import { startSelectGesture } from "./gestureStart";
import { cardIdAt, isOtherFinger, tappedCardId } from "./gestureTouch";
import type { Gesture, GestureOf, TouchPress } from "./gestureTypes";
import type { MoveSession } from "./moveSession";
import { commitNoteMoveGesture, commitNoteResize } from "./gestureNotes";
import { gestureContext, pointerWorld, type GestureRuntime } from "./gestureRuntime";
import { finishPan, startPan } from "./gesturePanPinch";
import { flushGestureMove } from "./gestureTrack";

type GestureFinishers = {
  readonly [K in Gesture["kind"]]: (
    run: GestureRuntime,
    gesture: GestureOf[K],
    event: ReactPointerEvent<HTMLDivElement>,
    notify: (text: string) => void,
  ) => void;
};

function endMoveDom(run: GestureRuntime, session: MoveSession | null): void {
  const { activeInkRef, rigRef } = run;
  run.journal.rewind();
  activeInkRef.current?.setPreviewShapes(null);
  if (session?.carryRig) rigRef.current?.setDragOffset(0, 0, false);
}

function openOnDoubleTap(run: GestureRuntime, cardId: string | undefined): void {
  if (cardId !== undefined && run.isDoubleTap(cardId)) run.openCard(cardId);
}

function finishTap(
  run: GestureRuntime,
  press: TouchPress,
  event: ReactPointerEvent<HTMLDivElement>,
  notify: (text: string) => void,
): void {
  if (run.tool !== "select") return openOnDoubleTap(run, cardIdAt(press.event.target));
  startSelectGesture(gestureContext(run), press.event, press.world);
  releasePointer(run, event, notify);
}

function finishShortcut(run: GestureRuntime, gesture: GestureOf["move"], notify: (text: string) => void) {
  const { state, selectionState, shortcutRef, sectionAnchors: { anchorLayoutsRef } } = run;
  const id = shortcutRef.current?.dataset.frameShortcut;
  if (!id || state.readonly) return notify("Frame shortcut unavailable");
  const current = state.present();
  const result = moveToFrame(current, id, gesture.ids, gesture.inkIds, anchorLayoutsRef.current);
  if (result.board !== current) {
    state.commitBoard(result.board);
    selectionState.clearAllSelections({ includeEngaged: true });
  }
  notify(result.message);
}

function finishMove(
  run: GestureRuntime,
  gesture: GestureOf["move"],
  event: ReactPointerEvent<HTMLDivElement>,
  notify: (text: string) => void,
): void {
  const { selectionState, overShortcut, showSnap, selectionOverlayRef } = run;
  endMoveDom(run, gesture.session);
  selectionOverlayRef.current?.setGuides([]);
  showSnap(NO_HITS);
  if (gesture.moved && gesture.session && overShortcut(event)) {
    return finishShortcut(run, gesture, notify);
  }
  const target = markdownDropTarget(run, gesture, event);
  if (target) return selectionState.selectOnlyCard(target);
  commitMoveGesture(gestureContext(run), gesture);
  openOnDoubleTap(run, tappedCardId(gesture, event.pointerType));
}

function finishRig(run: GestureRuntime, gesture: GestureOf["rig"]): void {
  const { state, journal, showSnap, setRigActive, activeInkRef, rigRef } = run;
  journal.rewind();
  activeInkRef.current?.setPreviewShapes(null);
  rigRef.current?.setLive(null);
  showSnap(NO_HITS);
  setRigActive(null);
  commitRigGesture(gestureContext(run), gesture);
  for (const id of gesture.cardIds) {
    const measured = contentHeights.get(heightKey(state.client.board, id));
    if (measured !== undefined) state.applyAutoFitHeight(id, measured);
  }
}

const gestureFinishers: GestureFinishers = {
  pinch: (run, _gesture, event) => {
    run.panFrame.cancel();
    const [remaining] = run.touchesRef.current.values();
    run.applyCamera(run.cameraRef.current, remaining ? "hold" : true);
    if (remaining) startPan(run, event, remaining);
  },
  "frame-move": (run, gesture) => {
    endMoveDom(run, gesture.session);
    commitFrameMoveGesture(gestureContext(run), gesture);
  },
  "frame-draw": (run, gesture, event) =>
    commitFrameDrawGesture(
      gestureContext(run),
      gesture,
      pointerWorld(run, event),
    ),
  lasso: (run, gesture) => commitLassoGesture(gestureContext(run), gesture),
  laser: () => {},
  "note-move": (run, gesture) => {
    run.journal.rewind();
    commitNoteMoveGesture(gestureContext(run), gesture);
  },
  "note-resize": (run, gesture) => {
    run.journal.rewind();
    const next = commitNoteResize(run.state.present(), gesture);
    if (next) run.state.commitBoard(next);
  },
  "edge-bend": (run, gesture) => {
    run.journal.rewind();
    const next = gesture.patch && patchEdge(run.state.present(), gesture.id, gesture.patch);
    if (next) run.selectionState.commitEdge(next, gesture.id);
  },
  pan: (run, gesture, event, notify) =>
    gesture.tapUntilMoved ? finishTap(run, gesture.tapUntilMoved, event, notify) : finishPan(run, gesture, event),
  move: finishMove,
  rig: finishRig,
  erase: (run, gesture) => {
    commitEraseGesture(gestureContext(run), gesture);
    run.state.setDraft(null);
  },
  marquee: (run, gesture) => commitMarqueeGesture(gestureContext(run), gesture),
  draw: (run, gesture) => {
    run.showSnap(NO_HITS);
    commitDrawGesture(gestureContext(run), gesture);
  },
};

const finishGesture = <K extends Gesture["kind"]>(
  run: GestureRuntime,
  kind: K,
  gesture: GestureOf[K],
  event: ReactPointerEvent<HTMLDivElement>,
  notify: (text: string) => void,
): void => gestureFinishers[kind](run, gesture, event, notify);

export function releasePointer(
  run: GestureRuntime,
  event: ReactPointerEvent<HTMLDivElement>,
  notify: (text: string) => void,
): void {
  const { gestureRef, touchesRef, pendingMoveRef, gestureFrame, capturedPointerRef, beginGesture } = run;
  const gesture = gestureRef.current;
  const ignored = gesture !== null && isOtherFinger(gesture, event, touchesRef.current);
  touchesRef.current.delete(event.pointerId);
  if (!gesture || ignored) return;
  if (gesture.kind === "pinch" && !gesture.ids.includes(event.pointerId)) return;
  if (pendingMoveRef.current) flushGestureMove(run);
  gestureFrame.cancel();
  capturedPointerRef.current = null;
  beginGesture(null);
  finishGesture(run, gesture.kind, gesture, event, notify);
}
