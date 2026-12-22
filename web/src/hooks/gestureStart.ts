import { editableInk, expandGroups, parentState } from "../engine/structure";
import { isInsideBox, containsPoint } from "../engine/planeGeometry";
import type { PointerEvent as ReactPointerEvent } from "react";
import { edgeAt } from "../engine/edgeGeometry";
import { frameEdgeAt } from "../engine/canvasFrames";
import { findTopInkAt } from "../engine/inkHitTest";
import { selectionBounds } from "../engine/inkShapeBounds";
import { createSnapTargetIndex, findSnapIndexed, SNAP_RADIUS_PX, type SnapHit } from "../engine/snap";
import { snapTargets } from "../engine/snapTargets";
import type { InkShape, RoughKind, Tool } from "../types";
import type { Point } from "../../../src/domain/geo";
import {
  EDGE_HIT_PX,
  FRAME_EDGE_HIT_PX,
  INK_HIT_PX,
  newId,
  newSeed,
  NO_HITS,
  NO_NOTES,
  patchEdge,
  PEN_PX,
  sameSet,
  SHAPE_TOOLS,
  visibleInk,
  type SelectionSnapshot,
} from "./canvasHelpers";
import { queryEdgeGroupEl } from "./gestureDom";
import { edgeElementsOf, materializeDraw, type Gesture, type GestureContext } from "./gestureTypes";

function beginMove(
  ctx: GestureContext,
  cardIds: ReadonlySet<string>,
  inkIds: ReadonlySet<string>,
  origin: Point,
): void {
  if (inkIds.size && editableInk(ctx.board, inkIds).size !== inkIds.size) return;
  ctx.beginGesture({
    kind: "move",
    ids: cardIds,
    inkIds,
    origin,
    moved: false,
    session: null,
    lastDx: 0,
    lastDy: 0,
    lastGuides: [],
  });
}

function startFrameDrag(
  ctx: GestureContext,
  event: ReactPointerEvent,
  frameId: string,
  world: Point,
): void {
  const present = ctx.state.present();
  const frame = present.frames.find((candidate) => candidate.id === frameId);
  if (!frame) return;
  const lock = parentState(present.frames, frame).lock;
  if (frame.locked || lock) {
    ctx.selection.selectOnlyFrame(lock ?? frameId);
    return;
  }
  if (ctx.isDoubleTap(`frame:${frameId}`)) {
    event.preventDefault();
    ctx.selection.setEditingFrame(frameId);
    return;
  }
  ctx.selection.selectOnlyFrame(frameId);
  ctx.beginGesture({
    kind: "frame-move",
    id: frameId,
    origin: world,
    base: present,
    frameBase: frame,
    moved: false,
    dx: 0,
    dy: 0,
    session: null,
    frameEls: [],
    inkEls: [],
    notes: [],
    follow: null,
  });
}

function straightenEdge(ctx: GestureContext, id: string): void {
  const next = patchEdge(ctx.state.present(), id, { bend: undefined });
  if (next) ctx.selection.commitEdge(next, id);
}

function startEdgeBend(ctx: GestureContext, id: string): void {
  if (ctx.isDoubleTap(`edge-mid:${id}`)) {
    straightenEdge(ctx, id);
    return;
  }
  const base = ctx.state.present();
  const edge = base.edges.find((candidate) => candidate.id === id);
  const from = edge && ctx.frames.get(edge.from);
  const to = edge && ctx.frames.get(edge.to);
  if (!edge || !from || !to) return;
  ctx.beginGesture({
    kind: "edge-bend",
    id,
    edge,
    from,
    to,
    ...edgeElementsOf(queryEdgeGroupEl(ctx.worldEl, id)),
    patch: null,
  });
}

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
  if (ctx.isDoubleTap(cardId)) {
    const kind = ctx.board.cards.find((card) => card.id === cardId)?.kind;
    if (kind !== "x-post" && kind !== "image" && kind !== "trace") sel.setEngaged(cardId);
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

  const zoom = ctx.camera.z;
  const { anchored, resolvedBoard } = ctx.sectionAnchors;
  const hitPool = visibleInk(resolvedBoard).filter((shape) => !anchored.hiddenIds.has(shape.id) && isInsideBox(parentState(resolvedBoard.frames, shape).clip, world));
  const hitInk = findTopInkAt(hitPool, world, INK_HIT_PX / zoom);
  if (hitInk) {
    handleSelectInk(ctx, event, hitInk, world);
    return;
  }
  const cardId = target?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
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

const canFillShape = (kind: RoughKind | undefined): boolean =>
  kind === "rect" || kind === "ellipse" || kind === "diamond";

const connectableCard = (kind: RoughKind | undefined, hit: SnapHit | null): string | null =>
  kind === "arrow" && hit?.target.kind === "card" ? hit.target.id : null;

const strokeWidth = (tool: Tool): number => (tool === "highlighter" ? 18 : PEN_PX);

const snapsEnds = (kind: RoughKind | undefined): boolean => kind === "line" || kind === "arrow";

export function startDrawGesture(
  ctx: GestureContext,
  event: ReactPointerEvent,
  world: Point,
): void {
  const roughKind = SHAPE_TOOLS[ctx.tool];
  const targetIndex = snapsEnds(roughKind)
    ? createSnapTargetIndex(snapTargets(ctx.state.present()))
    : null;
  const startHit = targetIndex
    ? findSnapIndexed(world, targetIndex, SNAP_RADIUS_PX / ctx.camera.z)
    : null;
  const start = startHit?.point ?? world;
  const pressure = event.pointerType === "pen" ? event.pressure : 0.5;
  const drawGesture: Extract<Gesture, { kind: "draw" }> = {
    kind: "draw",
    id: newId("ink"),
    seed: newSeed(),
    drawKind: roughKind ?? "stroke",
    recognize: ctx.tool === "autoshape",
    highlighter: ctx.tool === "highlighter",
    size: strokeWidth(ctx.tool) / ctx.camera.z,
    points: roughKind ? [] : [[world.x, world.y, pressure]],
    x1: start.x,
    y1: start.y,
    x2: start.x,
    y2: start.y,
    fill: event.altKey && canFillShape(roughKind),
    fromCard: connectableCard(roughKind, startHit),
    targetIndex,
    startHit,
    endHit: null,
  };
  ctx.showSnap(startHit ? [startHit] : NO_HITS);
  ctx.activeInk?.setDraft(materializeDraw(drawGesture, ctx.arrowPrefs));
  ctx.beginGesture(drawGesture);
}
