import { resolveBoardInk } from "../engine/anchoredInk";
import { lassoSelect, selectInMarquee } from "../engine/areaSelection";
import { rotatedShapeBounds } from "../engine/inkShapeBounds";
import { notesInLasso, notesInRect, openNoteBoxes, targetLookup } from "../engine/noteTargetBounds";
import { boundsIntersect, containsPoint, isInsideBox, normalizeRect } from "../engine/planeGeometry";
import { editableInk, isItemLocked, parentState } from "../engine/structure";
import type { Board } from "../types";
import type { Point } from "../../../src/domain/geo";
import { NO_NOTES } from "./emptyCollections";
import type { Gesture, GestureContext } from "./gestureTypes";
import { DRAG_SLOP_PX } from "./pointerThresholds";
import { sameSet } from "./selectionSnapshot";
import { visibleInk } from "./visibleInk";

export function applyMarqueeFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "marquee" }>,
  world: Point,
): void {
  gesture.last = world;
  const movedPastSlop =
    Math.hypot(world.x - gesture.origin.x, world.y - gesture.origin.y) * ctx.camera.z >=
    DRAG_SLOP_PX;
  if (!gesture.moved && movedPastSlop) gesture.moved = true;
  if (!gesture.moved) return;
  const rect = normalizeRect(gesture.origin, world);
  ctx.selectionOverlay?.setMarquee(rect);
  if (gesture.geometry?.board !== ctx.board || gesture.geometry.targets !== ctx.targets) {
    gesture.geometry = {
      board: ctx.board,
      targets: ctx.targets,
      shapes: visibleInk(ctx.board).map((shape) => ({
        id: shape.id,
        bounds: rotatedShapeBounds(shape),
        clip: parentState(ctx.board.frames, shape).clip,
      })),
      notes: openNoteBoxes(ctx.board.marks, ctx.targets),
    };
  }
  const hit = selectInMarquee(ctx.board.cards, gesture.geometry.shapes, rect);
  const nextCards = new Set([...gesture.base, ...hit.cardIds]);
  const nextInk = editableInk(ctx.board, new Set([...gesture.baseInk, ...hit.inkIds]));
  const nextNotes = new Set([
    ...gesture.baseNotes,
    ...notesInRect(gesture.geometry.notes, rect),
  ]);
  const current = ctx.selection.selectionRef.current;
  if (!sameSet(current.selection, nextCards)) ctx.selection.setSelection(nextCards);
  if (!sameSet(current.inkSelection, nextInk)) ctx.selection.setInkSelection(nextInk);
  if (!sameSet(current.selectedNotes, nextNotes)) ctx.selection.setSelectedNotes(nextNotes);
}

export function commitMarqueeGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "marquee" }>,
): void {
  ctx.selectionOverlay?.setMarquee(null);
  const present = ctx.state.present();
  const { selection: sel } = ctx;
  if (!gesture.moved) {
    const frame = present.frames.findLast((candidate) => containsPoint(candidate, gesture.origin) && isInsideBox(parentState(present.frames, candidate).clip, gesture.origin));
    if (frame) {
      sel.setSelectedFrame(parentState(present.frames, frame).lock ?? frame.id);
      sel.setSelectedNotes(NO_NOTES);
      sel.setSelectedEdge(null);
    }
    return;
  }
  const current = sel.selectionRef.current;
  if (current.selection.size > 0 || current.inkSelection.size > 0 || current.selectedNotes.size > 0) {
    return;
  }
  const rect = normalizeRect(gesture.origin, gesture.last);
  const touchedFrame = present.frames.findLast((candidate) => {
    const clip = parentState(present.frames, candidate).clip;
    return !isItemLocked(present.frames, candidate) && (!clip || boundsIntersect(clip, rect)) && boundsIntersect(candidate, rect);
  });
  if (touchedFrame) {
    sel.setSelectedFrame(touchedFrame.id);
    sel.setSelectedNotes(NO_NOTES);
    sel.setSelectedEdge(null);
  }
}

export function commitLassoGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "lasso" }>,
): void {
  ctx.selectionOverlay?.setLasso(null);
  const present = ctx.state.present();
  const resolved = resolveBoardInk(
    present.ink,
    present.cards,
    ctx.anchorLayouts,
    present.frames,
  );
  const visible: Board = {
    ...present,
    ink: resolved.ink.filter((shape) => !resolved.hiddenIds.has(shape.id)),
  };
  const hit = lassoSelect(visible, gesture.points);
  ctx.selection.setSelection(new Set(hit.cards));
  ctx.selection.setInkSelection(editableInk(present, new Set(hit.ink)));
  ctx.selection.setSelectedNotes(
    new Set(notesInLasso(present.marks, targetLookup(visible), gesture.points)),
  );
}
