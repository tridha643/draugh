import type { PointerEvent as ReactPointerEvent } from "react";
import { frameEdgeAt } from "../engine/canvasFrames";
import { edgeAt } from "../engine/edgeGeometry";
import { findTopInkAt } from "../engine/inkHitTest";
import { selectionBounds } from "../engine/inkShapeBounds";
import { containsPoint, isInsideBox } from "../engine/planeGeometry";
import { expandGroups, parentState } from "../engine/structure";
import type { InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";
import { NO_NOTES } from "./emptyCollections";
import { startEdgeBend } from "./gestureEdgeBend";
import { startFrameDrag } from "./gestureFrames";
import { beginMove } from "./gestureMove";
import { cardIdAt } from "./gestureTouch";
import type { GestureContext } from "./gestureTypes";
import { newId } from "./newIds";
import { EDGE_HIT_PX, FRAME_EDGE_HIT_PX, INK_HIT_PX } from "./pointerThresholds";
import { sameSet, type SelectionSnapshot } from "./selectionSnapshot";
import { visibleInk } from "./visibleInk";

function handleSelectInk(
  ctx: GestureContext,
  event: ReactPointerEvent,
  hitInk: InkShape,
  world: Point,
): void {
  const { selection: sel } = ctx;
  const lock = parentState(ctx.board.frames, hitInk).lock;
  if (lock) {
    sel.selectOnlyFrame(lock);
    return;
  }
  const picked = expandGroups(ctx.board.ink, new Set([hitInk.id]));
  if (hitInk.kind === "text" && !hitInk.locked && !hitInk.groupId && !event.shiftKey && ctx.isDoubleTap(`text:${hitInk.id}`)) {
    event.preventDefault();
    sel.setInkSelection(new Set([hitInk.id]));
    ctx.setTextDraft({
      key: newId("text"),
      x: hitInk.x,
      y: hitInk.y - hitInk.size,
      editId: hitInk.id,
      text: hitInk.text,
      size: hitInk.size,
      ...(hitInk.fontFamily ? { fontFamily: hitInk.fontFamily } : {}),
    });
    return;
  }
  if (sel.selectedEdge !== null) sel.setSelectedEdge(null);
  if (sel.engaged !== null) sel.setEngaged(null);
  if (event.shiftKey) {
    const next = new Set(sel.inkSelection);
    for (const id of picked) {
      if (sel.inkSelection.has(hitInk.id)) next.delete(id);
      else next.add(id);
    }
    sel.setInkSelection(next);
    return;
  }
  const keepGroup = sel.inkSelection.has(hitInk.id);
  const inkIds = keepGroup ? sel.inkSelection : picked;
  const cardIds = keepGroup ? sel.selection : new Set<string>();
  if (!keepGroup) {
    sel.setInkSelection(inkIds);
    if (sel.selection.size > 0) sel.setSelection(cardIds);
  }
  beginMove(ctx, cardIds, inkIds, world);
}

function handleSelectCard(
  ctx: GestureContext,
  event: ReactPointerEvent,
  cardId: string,
  world: Point,
): void {
  const { selection: sel } = ctx;
  // why: a touch double tap opens the card on release instead, so a quick second press can still drag it.
  if (event.pointerType !== "touch" && ctx.isDoubleTap(cardId)) {
    const kind = ctx.board.cards.find((card) => card.id === cardId)?.kind;
    if (kind !== "image" && kind !== "trace") sel.setEngaged(cardId);
    return;
  }
  if (sel.selectedEdge !== null) sel.setSelectedEdge(null);
  if (event.shiftKey && sel.selection.has(cardId)) {
    sel.setSelection(new Set([...sel.selection].filter((id) => id !== cardId)));
    return;
  }
  const keepGroup = sel.selection.has(cardId);
  const cardIds = keepGroup
    ? sel.selection
    : new Set(event.shiftKey ? [...sel.selection, cardId] : [cardId]);
  const inkIds = keepGroup || event.shiftKey ? sel.inkSelection : new Set<string>();
  if (!sameSet(sel.selection, cardIds)) sel.setSelection(cardIds);
  if (inkIds !== sel.inkSelection) sel.setInkSelection(inkIds);
  if (sel.engaged !== cardId) sel.setEngaged(null);
  beginMove(ctx, cardIds, inkIds, world);
}

export function startSelectGesture(
  ctx: GestureContext,
  event: ReactPointerEvent,
  world: Point,
): void {
  const { selection: sel } = ctx;
  const target = event.target instanceof Element ? event.target : null;
  const midEdgeId = target?.closest("[data-edge-mid]")?.getAttribute("data-edge-mid");
  if (midEdgeId) {
    startEdgeBend(ctx, midEdgeId);
    return;
  }
  const frameLabelId = target?.closest<HTMLElement>("[data-frame-label]")?.dataset.frameLabel;
  if (frameLabelId) {
    startFrameDrag(ctx, event, frameLabelId, world);
    return;
  }
  if (sel.selectedFrame !== null) sel.setSelectedFrame(null);
  const cardId = cardIdAt(target);
  if (sel.inspectId !== null && sel.inspectId !== cardId) sel.setInspectId(null);

  const zoom = ctx.camera.z;
  const { anchored, resolvedBoard } = ctx.sectionAnchors;
  const hitPool = visibleInk(resolvedBoard).filter((shape) => !anchored.hiddenIds.has(shape.id) && isInsideBox(parentState(resolvedBoard.frames, shape).clip, world));
  const hitInk = findTopInkAt(hitPool, world, INK_HIT_PX / zoom);
  if (hitInk) {
    handleSelectInk(ctx, event, hitInk, world);
    return;
  }
  if (cardId) {
    handleSelectCard(ctx, event, cardId, world);
    return;
  }
  if (sel.engaged !== null) sel.setEngaged(null);
  const edgeFrameId = frameEdgeAt(ctx.board.frames, world, FRAME_EDGE_HIT_PX / zoom);
  if (edgeFrameId) {
    startFrameDrag(ctx, event, edgeFrameId, world);
    return;
  }
  const hitEdgeId = edgeAt(ctx.frames, ctx.board.edges, world, EDGE_HIT_PX / zoom);
  if (hitEdgeId) {
    sel.selectOnlyEdge(hitEdgeId);
    return;
  }
  if (sel.selectedEdge !== null) sel.setSelectedEdge(null);

  const rigBox = event.shiftKey ? null : selectionBounds(ctx.selectedCards, ctx.selectedShapes);
  if (
    rigBox && containsPoint(rigBox, world) &&
    (ctx.selectedCards.length || ctx.selectedShapes.some((s) => isInsideBox(parentState(ctx.board.frames, s).clip, world)))
  ) {
    beginMove(ctx, sel.selection, sel.inkSelection, world);
    return;
  }
  const baseCards = event.shiftKey ? sel.selection : new Set<string>();
  const baseInk = event.shiftKey ? sel.inkSelection : new Set<string>();
  const baseNotes = event.shiftKey ? sel.selectedNotes : NO_NOTES;
  if (!sameSet(sel.selection, baseCards)) sel.setSelection(baseCards);
  if (!sameSet(sel.inkSelection, baseInk)) sel.setInkSelection(baseInk);
  const previous: SelectionSnapshot = {
    cards: sel.selection,
    ink: sel.inkSelection,
    notes: sel.selectedNotes,
    frame: sel.selectedFrame,
    edge: sel.selectedEdge,
  };
  ctx.beginGesture({
    kind: "marquee",
    origin: world,
    last: world,
    moved: false,
    base: baseCards,
    baseInk,
    baseNotes,
    prev: previous,
  });
}
