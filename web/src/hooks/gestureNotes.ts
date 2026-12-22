import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import type { Camera } from "../engine/camera";
import type { DomJournal } from "../engine/gesture";
import { createSnapIndex, snapMoveIndexed, SNAP_THRESHOLD_PX } from "../engine/alignmentGuides";
import { leaderPath } from "../engine/noteLeader";
import { noteKey } from "../engine/notes";
import { noteOffsetAt, noteSizeOf, resizeNote, type NoteResizeEdge } from "../engine/notePlacement";
import { notePosition, noteTargetBounds, openNoteBoxes, targetLookup, type TargetLookup } from "../engine/noteTargetBounds";
import { isClosedShape } from "../engine/rigShapes";
import { rotatedShapeBounds } from "../engine/inkShapeBounds";
import { autoGrow } from "../primitives/MarkNote";
import type { Board } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { queryLeaderEl, queryNoteEl } from "./canvasElements";
import type { Gesture, GestureContext } from "./gestureTypes";
import { DRAG_SLOP_PX } from "./pointerThresholds";

export function buildNoteMoveGesture(
  present: Board,
  targets: TargetLookup,
  worldEl: HTMLElement | null,
  id: string,
  origin: Point,
  shift: boolean,
): Extract<Gesture, { kind: "note-move" }> | null {
  const mark = present.marks.find((candidate) => candidate.id === id);
  const position = mark ? notePosition(mark, targets) : null;
  if (!mark || !position) return null;
  const presentTargets = targetLookup(present);
  const snapBoxes: Bounds[] = [
    ...present.cards.map((card) => card.frame),
    ...present.frames,
    ...present.ink.flatMap((shape) =>
      isClosedShape(shape) || (shape.kind === "text" && shape.text.trim().length > 0)
        ? [rotatedShapeBounds(shape)]
        : [],
    ),
    ...openNoteBoxes(present.marks, presentTargets).flatMap((note) =>
      note.key === noteKey(mark) ? [] : [note.box],
    ),
  ];
  return {
    kind: "note-move",
    id,
    origin,
    start: position,
    frame: noteTargetBounds(mark, presentTargets),
    size: noteSizeOf(mark.note),
    el: queryNoteEl(worldEl, id),
    leaderEl: queryLeaderEl(worldEl, id),
    snapIndex: createSnapIndex(snapBoxes),
    moved: false,
    at: position,
    shift,
  };
}

export function applyNoteMoveFrame(
  gesture: Extract<Gesture, { kind: "note-move" }>,
  world: Point,
  altKey: boolean,
  camera: Camera,
  journal: DomJournal,
  selectionOverlay: SelectionOverlayHandle | null,
  markDragging: () => void,
): void {
  const dx = world.x - gesture.origin.x;
  const dy = world.y - gesture.origin.y;
  if (!gesture.moved && Math.hypot(dx, dy) * camera.z < DRAG_SLOP_PX) return;
  if (!gesture.moved) markDragging();
  gesture.moved = true;
  const rawX = gesture.start.x + dx;
  const rawY = gesture.start.y + dy;
  const snap = altKey
    ? { dx: 0, dy: 0, guides: [] }
    : snapMoveIndexed(
        { x: rawX, y: rawY, w: gesture.size.w, h: gesture.size.h },
        gesture.snapIndex,
        SNAP_THRESHOLD_PX / camera.z,
      );
  gesture.at = { x: rawX + snap.dx, y: rawY + snap.dy };
  if (gesture.el) {
    journal.style(gesture.el, "transform", `translate3d(${gesture.at.x}px, ${gesture.at.y}px, 0)`);
  }
  if (gesture.frame && gesture.leaderEl) {
    journal.attr(
      gesture.leaderEl,
      "d",
      leaderPath(gesture.frame, { ...noteOffsetAt(gesture.frame, gesture.at), ...gesture.size }),
    );
  }
  selectionOverlay?.setGuides(snap.guides);
}

export function commitNoteMoveGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "note-move" }>,
): void {
  ctx.selectionOverlay?.setGuides([]);
  if (!gesture.moved) {
    const mark = ctx.state.present().marks.find((candidate) => candidate.id === gesture.id);
    const key = mark ? noteKey(mark) : gesture.id;
    if (gesture.shift) {
      const next = new Set(ctx.selection.selectionRef.current.selectedNotes);
      if (!next.delete(key)) next.add(key);
      ctx.selection.setSelectedNotes(next);
      return;
    }
    ctx.selection.selectOnlyNote(key);
    gesture.el?.focus({ preventScroll: true });
    return;
  }
  const present = ctx.state.present();
  const offset = noteOffsetAt(gesture.frame, gesture.at);
  ctx.state.commitBoard({
    ...present,
    marks: present.marks.map((mark) =>
      mark.id === gesture.id && mark.note
        ? { ...mark, note: { ...mark.note, ...offset } }
        : mark,
    ),
  });
}

export function buildNoteResizeGesture(
  present: Board,
  worldEl: HTMLElement | null,
  id: string,
  edge: NoteResizeEdge,
  origin: Point,
): Extract<Gesture, { kind: "note-resize" }> | null {
  const mark = present.marks.find((candidate) => candidate.id === id);
  const element = queryNoteEl(worldEl, id);
  if (!mark?.note || !element) return null;
  const start = { w: mark.note.w ?? element.offsetWidth, h: mark.note.h ?? element.offsetHeight };
  return { kind: "note-resize", id, edge, origin, start, el: element, size: start };
}

export function applyNoteResizeFrame(
  gesture: Extract<Gesture, { kind: "note-resize" }>,
  world: Point,
  journal: DomJournal,
): void {
  gesture.size = resizeNote(gesture.start, gesture.edge, {
    x: world.x - gesture.origin.x,
    y: world.y - gesture.origin.y,
  });
  if (!gesture.el) return;
  journal.style(gesture.el, "width", `${gesture.size.w}px`);
  journal.style(gesture.el, "min-height", `${gesture.size.h}px`);
  journal.attr(gesture.el, "data-sized", "");
  const textarea = gesture.el.querySelector("textarea");
  if (textarea) autoGrow(textarea);
}

export function commitNoteResize(
  present: Board,
  gesture: Extract<Gesture, { kind: "note-resize" }>,
): Board | null {
  const mark = present.marks.find((candidate) => candidate.id === gesture.id);
  if (
    !mark?.note ||
    gesture.size === gesture.start ||
    (mark.note.w === gesture.size.w && mark.note.h === gesture.size.h)
  ) {
    return null;
  }
  return {
    ...present,
    marks: present.marks.map((candidate) =>
      candidate === mark && candidate.note
        ? { ...candidate, note: { ...candidate.note, ...gesture.size } }
        : candidate,
    ),
  };
}
