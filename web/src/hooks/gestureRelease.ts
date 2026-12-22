import type { PointerEvent as ReactPointerEvent } from "react";
import { moveToFrame } from "../engine/frameShortcut";
import { contentHeights, heightKey } from "../primitives/liveCardFrames";
import { patchEdge } from "./edgePatch";
import { NO_HITS } from "./emptyCollections";
import { commitLassoGesture, commitMarqueeGesture } from "./gestureAreaSelect";
import { commitDrawGesture } from "./gestureDraw";
import { commitEraseGesture } from "./gestureErase";
import { commitFrameDrawGesture, commitFrameMoveGesture } from "./gestureFrames";
import { commitMoveGesture } from "./gestureMove";
import { commitRigGesture } from "./gestureRig";
import type { Gesture, GestureOf } from "./gestureTypes";
import type { MoveSession } from "./moveSession";
import { commitNoteMoveGesture, commitNoteResize } from "./gestureNotes";
import { gestureContext, pointerWorld, type GestureRuntime } from "./gestureRuntime";
import { finishPan } from "./gesturePanPinch";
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

function finishMove(
  run: GestureRuntime,
  gesture: GestureOf["move"],
  event: ReactPointerEvent<HTMLDivElement>,
  notify: (text: string) => void,
): void {
  const { state, selectionState, shortcutRef, overShortcut, showSnap, selectionOverlayRef } = run;
  const { anchorLayoutsRef } = run.sectionAnchors;
  endMoveDom(run, gesture.session);
  selectionOverlayRef.current?.setGuides([]);
  showSnap(NO_HITS);
  if (gesture.moved && gesture.session && overShortcut(event)) {
    const id = shortcutRef.current?.dataset.frameShortcut;
    if (!id || state.readonly) return notify("Frame shortcut unavailable");
    const current = state.present();
    const result = moveToFrame(current, id, gesture.ids, gesture.inkIds, anchorLayoutsRef.current);
    if (result.board !== current) {
      state.commitBoard(result.board);
      selectionState.clearAllSelections({ includeEngaged: true });
    }
    notify(result.message);
    return;
  }
  commitMoveGesture(gestureContext(run), gesture);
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
  pinch: (run) => {
    run.panFrame.cancel();
    run.applyCamera(run.cameraRef.current, true);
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
  pan: finishPan,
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
  touchesRef.current.delete(event.pointerId);
  const gesture = gestureRef.current;
  if (!gesture) return;
  if (gesture.kind === "pinch" && !gesture.ids.includes(event.pointerId)) return;
  if (pendingMoveRef.current) flushGestureMove(run);
  gestureFrame.cancel();
  capturedPointerRef.current = null;
  beginGesture(null);
  finishGesture(run, gesture.kind, gesture, event, notify);
}
