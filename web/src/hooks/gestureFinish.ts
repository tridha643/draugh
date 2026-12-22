import { editRuns } from "../engine/richText";
import { editableInk, inkParent, isItemLocked, parentState } from "../engine/structure";
import { isInsideBox, containsPoint, normalizeRect, boundsIntersect } from "../engine/planeGeometry";
import { edgeId } from "../engine/edgeGeometry";
import { addFrame, deleteFrame, MIN_FRAME_SIZE, moveFrame } from "../engine/canvasFrames";
import { bringToFront, cardAt } from "../engine/cardMoves";
import { deleteInk } from "../engine/eraseInk";
import { lassoSelect } from "../engine/areaSelection";
import { noteKey } from "../engine/notes";
import { noteOffsetAt } from "../engine/notePlacement";
import { notesInLasso, targetLookup } from "../engine/noteTargetBounds";
import { editWaypoint } from "../engine/lineHandles";
import { nudgeSelection } from "../engine/translateSelection";
import { clampTextSize } from "../engine/resizeBounds";
import { isLineShape } from "../engine/rigShapes";
import { isWaypoint, type RigHandle } from "../engine/rigHandles";
import { setLineRouting } from "../engine/lineRouting";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { buildDocumentAnchor, reconcileMovedAnchors, shapeLivesInsideCard, supportsSectionAnchor } from "../engine/sectionAnchor";
import { resolveBoardInk } from "../engine/anchoredInk";
import { fitToContent, isAutoFitKind } from "../engine/sizing";
import { rebindMovedLines } from "../engine/lineBindings";
import { SNAP_RADIUS_PX } from "../engine/snap";
import { contentHeights, currentCardScrollTop, heightKey } from "../primitives/ArtifactCard";
import type { Board, Card, InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";
import {
  carriedKeys,
  isShapeBigEnough,
  lineIdsIn,
  newId,
  newSeed,
  NO_NOTES,
  TEXT_PX,
  withRig,
  type TextDraft,
} from "./canvasHelpers";
import { materializeDraw, type Gesture, type GestureContext } from "./gestureTypes";

function placeOnBoard(present: Board, shape: InkShape, hostCard: Card | null): InkShape {
  if (!hostCard) {
    const parentId = inkParent(present.frames, shape);
    return parentId ? { ...shape, parentId } : shape;
  }
  if (!supportsSectionAnchor(hostCard)) return { ...shape, cardId: hostCard.id };
  return {
    ...shape,
    cardId: hostCard.id,
    sectionAnchor: buildDocumentAnchor(shape, hostCard.frame, currentCardScrollTop(hostCard.id)),
  };
}

export function commitFinishedShape(ctx: GestureContext, shape: InkShape): void {
  const { state, camera, selection, activeInk, afterCreate, resolveAndPatchAnchor } = ctx;
  activeInk?.setDraft(null);
  if (!isShapeBigEnough(shape, camera.z)) return;
  const present = state.present();
  const bounds = inkShapeBounds(shape);
  const hitCard = cardAt(present.cards, {
    x: bounds.x + bounds.w / 2,
    y: bounds.y + bounds.h / 2,
  });
  const hostCard = hitCard && shapeLivesInsideCard(shape, hitCard.frame) ? hitCard : null;
  const placed = placeOnBoard(present, shape, hostCard);
  state.commitBoard({ ...present, ink: [...present.ink, placed] });
  if (hostCard && supportsSectionAnchor(hostCard)) resolveAndPatchAnchor(placed, hostCard);
  if (afterCreate() && placed.kind !== "text") {
    selection.setSelection(new Set());
    selection.setInkSelection(new Set([placed.id]));
  }
}

export function commitMoveGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "move" }>,
): void {
  if (!gesture.moved || !gesture.session) return;
  const base = bringToFront(ctx.state.present(), gesture.ids);
  const nudged = nudgeSelection(
    base.cards,
    base.ink,
    gesture.ids,
    gesture.inkIds,
    gesture.lastDx,
    gesture.lastDy,
  );
  const reconciled = reconcileMovedAnchors(
    nudged.shapes,
    base.ink,
    nudged.cards,
    gesture.ids,
    gesture.inkIds,
    gesture.lastDx,
    gesture.lastDy,
    ctx.anchorLayouts,
    cardAt,
  );
  const shapes = base.frames.length ? reconciled.shapes.map((shape) => {
    if (!gesture.inkIds.has(shape.id)) return shape;
    const parentId = inkParent(base.frames, shape);
    return shape.parentId === parentId ? shape : { ...shape, parentId };
  }) : reconciled.shapes;
  ctx.state.commitBoard(
    rebindMovedLines(
      withRig(base, { cards: nudged.cards, shapes }),
      lineIdsIn(base.ink, gesture.inkIds),
      carriedKeys(gesture.ids, gesture.inkIds),
      SNAP_RADIUS_PX / ctx.camera.z,
    ),
  );
  for (const item of reconciled.reanchor) ctx.resolveAndPatchAnchor(item.shape, item.card);
}

export function commitFrameMoveGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "frame-move" }>,
): void {
  if (!gesture.moved) return;
  const carried = new Set(gesture.session?.cards.map((card) => card.id));
  ctx.state.commitBoard(moveFrame(bringToFront(ctx.state.present(), carried), gesture.id, gesture.dx, gesture.dy));
}

export function commitRigGesture(
  ctx: GestureContext,
  { cardIds, inkIds, result }: Extract<Gesture, { kind: "rig" }>,
): void {
  if (!result) return;
  const present = ctx.state.present();
  const frames = new Map(result.cards.map((card) => [card.id, card.frame]));
  const shapes = new Map(result.ink.map((shape) => [shape.id, shape]));
  ctx.state.commitBoard({
    ...present,
    cards: present.cards.map((card) => (cardIds.has(card.id) ? { ...card, frame: frames.get(card.id) ?? card.frame } : card)),
    ink: present.ink.map((shape) => (inkIds.has(shape.id) ? (shapes.get(shape.id) ?? shape) : shape)),
  });
}

export function commitEraseGesture(
  ctx: GestureContext,
  { base, result }: Extract<Gesture, { kind: "erase" }>,
): void {
  const kept = new Set([...result.ink, ...result.frames].map((item) => item.id));
  const erasedInk = base.ink.filter((shape) => !kept.has(shape.id)).map((shape) => shape.id);
  const erasedFrames = base.frames.filter((frame) => !kept.has(frame.id));
  const next = deleteInk(ctx.state.present(), new Set(erasedInk));
  ctx.state.commitBoard(erasedFrames.reduce((board, frame) => deleteFrame(board, frame.id), next));
}

export function commitFrameDrawGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "frame-draw" }>,
  worldEnd: Point,
): void {
  ctx.selectionOverlay?.setFramePreview(null);
  const rect = normalizeRect(gesture.origin, worldEnd);
  if (rect.w * ctx.camera.z < MIN_FRAME_SIZE || rect.h * ctx.camera.z < MIN_FRAME_SIZE) return;
  const id = newId("frame");
  ctx.state.commitBoard(addFrame(ctx.state.present(), id, rect));
  ctx.selection.selectOnlyFrame(id);
  ctx.afterCreate();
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

export function commitDrawGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "draw" }>,
): void {
  const endTarget = gesture.endHit?.target;
  if (gesture.fromCard && endTarget?.kind === "card" && endTarget.id !== gesture.fromCard) {
    ctx.activeInk?.setDraft(null);
    ctx.connectCards(gesture.fromCard, endTarget.id);
    if (ctx.afterCreate()) {
      ctx.selection.setSelection(new Set());
      ctx.selection.setInkSelection(new Set());
      ctx.selection.setSelectedEdge(edgeId(gesture.fromCard, endTarget.id));
    }
    return;
  }
  const draft = materializeDraw(gesture, ctx.arrowPrefs);
  const finalized = draft.kind === "stroke" ? { ...draft, points: draft.points.slice() } : draft;
  if (gesture.recognize) {
    const points = gesture.points.slice();
    void import("../engine/shapeRecognizer").then(({ recognizeShape }) => {
      const recognized = recognizeShape(points);
      commitFinishedShape(
        ctx,
        recognized ? { id: gesture.id, seed: gesture.seed, ...recognized } : finalized,
      );
    });
    return;
  }
  commitFinishedShape(ctx, finalized);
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

function commitTextEdit(ctx: GestureContext, editId: string, text: string): void {
  const present = ctx.state.present();
  const current = present.ink.find((shape) => shape.id === editId);
  if (!current || current.kind !== "text" || isItemLocked(present.frames, current) || current.text === text) return;
  const ink = text.trim()
    ? present.ink.map((shape) => (shape.id === editId ? { ...current, text, richText: editRuns(current.richText, text) } : shape))
    : present.ink.filter((shape) => shape.id !== editId);
  if (!text.trim()) ctx.selection.setInkSelection(new Set());
  ctx.state.commitBoard({ ...present, ink });
}

export function commitTextDraft(
  ctx: GestureContext,
  draft: TextDraft | null,
  raw: string | null,
): void {
  if (!draft || raw === null) return;
  const text = raw.trimEnd();
  if (draft.editId) {
    commitTextEdit(ctx, draft.editId, text);
    return;
  }
  if (!text.trim()) return;
  const size = clampTextSize(TEXT_PX / ctx.camera.z);
  commitFinishedShape(ctx, {
    id: newId("ink"),
    seed: newSeed(),
    kind: "text",
    x: draft.x,
    y: draft.y + size,
    text,
    size,
  });
}

function fitTappedCard(
  boardId: string,
  present: Board,
  selection: ReadonlySet<string>,
  isDoubleTap: (key: string) => boolean,
): Board | null {
  const card = present.cards.find((candidate) => selection.has(candidate.id));
  if (!card || !isAutoFitKind(card.kind) || !isDoubleTap(`fit:${card.id}`)) return null;
  return {
    ...present,
    cards: present.cards.map((candidate) =>
      candidate.id === card.id
        ? fitToContent(candidate, contentHeights.get(heightKey(boardId, card.id)), present)
        : candidate,
    ),
  };
}

function straightenTappedLine(
  handle: "mid" | `waypoint-${number}`,
  present: Board,
  inkSelection: ReadonlySet<string>,
  isDoubleTap: (key: string) => boolean,
): Board | null {
  const loneShape = present.ink.find((shape) => inkSelection.has(shape.id));
  if (!loneShape || !isLineShape(loneShape) || !isDoubleTap(`${handle}:${loneShape.id}`)) return null;
  const next = handle === "mid"
    ? setLineRouting(loneShape, "straight")
    : editWaypoint(loneShape, handle, null);
  return { ...present, ink: present.ink.map((shape) => shape === loneShape ? next : shape) };
}

export function tryDoubleTapRigHandle(
  boardId: string,
  handle: RigHandle,
  present: Board,
  selection: ReadonlySet<string>,
  inkSelection: ReadonlySet<string>,
  isDoubleTap: (key: string) => boolean,
  commitBoard: (board: Board) => void,
): boolean {
  let next: Board | null = null;
  if ((handle === "s" || handle === "n") && selection.size === 1 && inkSelection.size === 0) {
    next = fitTappedCard(boardId, present, selection, isDoubleTap);
  } else if ((handle === "mid" || isWaypoint(handle)) && inkSelection.size === 1 && selection.size === 0) {
    next = straightenTappedLine(handle, present, inkSelection, isDoubleTap);
  }
  if (!next) return false;
  commitBoard(next);
  return true;
}
