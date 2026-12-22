import { frameDescendants, editableInk, parentState } from "../engine/structure";
import { edgeBendAt } from "../engine/edgeGeometry";
import { edgePaths } from "../engine/edgePaths";
import { withoutCarried } from "../engine/gesture";
import { eraseAt } from "../engine/eraseInk";
import { itemsInFrame } from "../engine/canvasFrames";
import { normalizeRect } from "../engine/planeGeometry";
import { snapMoveIndexed, SNAP_THRESHOLD_PX } from "../engine/alignmentGuides";
import { notesInRect, openNoteBoxes } from "../engine/noteTargetBounds";
import { moveEndpoint } from "../engine/lineHandles";
import { rotatedShapeBounds } from "../engine/inkShapeBounds";
import { selectInMarquee } from "../engine/areaSelection";
import { findSnapIndexed, SNAP_RADIUS_PX, type SnapHit, type SnapTargetIndex } from "../engine/snap";
import { lineEnd, otherEndKey, placeEndpoint, type LineEnd, type LineInk } from "../engine/lineBindings";
import { targetKey } from "../engine/snapTargets";
import type { Card, Frame } from "../types";
import type { Point } from "../../../src/domain/geo";
import {
  carriedKeys,
  DRAG_SLOP_PX,
  ERASE_PX,
  NO_HITS,
  sameSet,
  visibleInk,
} from "./canvasHelpers";
import {
  computeRigFollowers,
  computeRigStep,
  createMoveSession,
  flushDragDom,
  flushEdgeBindingsDom,
  flushNoteDom,
  flushRigPinnedNotes,
  noteBindingsFor,
  previewFollow,
  queryFrameEl,
  queryInkEl,
} from "./gestureDom";
import {
  materializeDraw,
  planFollow,
  type Gesture,
  type GestureContext,
  type PendingMove,
} from "./gestureTypes";

export function applyFrameMove(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "frame-move" }>,
  world: Point,
): void {
  const { state, camera, worldEl, journal, anchorLayouts, activeInk, rig, selectionOverlay, showSnap, markDragging } =
    ctx;
  const dx = world.x - gesture.origin.x;
  const dy = world.y - gesture.origin.y;
  if (!gesture.moved && Math.hypot(dx, dy) * camera.z < DRAG_SLOP_PX) return;
  if (!gesture.moved) {
    gesture.moved = true;
    markDragging();
    const moving = frameDescendants(gesture.base.frames, gesture.id);
    const inside = itemsInFrame(gesture.base, gesture.frameBase, moving);
    const cardIds = new Set(inside.cards);
    gesture.session =
      cardIds.size > 0
        ? createMoveSession({
            world: worldEl,
            journal,
            present: state.present(),
            anchorLayouts,
            cardIds,
            follow: false,
          })
        : null;
    const baseBoard = gesture.session?.base ?? gesture.base;
    gesture.follow = planFollow(
      worldEl,
      baseBoard,
      carriedKeys(cardIds, inside.ink, moving),
      new Set(inside.ink),
      null,
    );
    for (const frame of gesture.base.frames) {
      if (!moving.has(frame.id)) continue;
      const el = queryFrameEl(worldEl, frame.id);
      const clip = worldEl?.querySelector<SVGRectElement>(`[data-frame-clip="${CSS.escape(frame.id)}"]`) ?? null;
      if (el) gesture.frameEls.push({ el, base: frame, clip });
    }
    const inkEls = inside.ink.flatMap((id) => {
      const element = queryInkEl(worldEl, id);
      return element ? [element] : [];
    });
    gesture.inkEls = withoutCarried(inkEls, gesture.session?.ink ?? []);
    gesture.notes = noteBindingsFor(worldEl, baseBoard, {
      cards: new Set(),
      ink: new Set(inside.ink),
      frames: moving,
    });
    state.draggingRef.current = cardIds;
  }
  gesture.dx = dx;
  gesture.dy = dy;
  flushNoteDom(journal, gesture.notes, dx, dy);
  for (const { el, base, clip } of gesture.frameEls) {
    journal.style(el, "transform", `translate3d(${base.x + dx}px, ${base.y + dy}px, 0)`);
    if (clip) journal.attr(clip, "transform", `translate(${dx} ${dy})`);
  }
  for (const element of gesture.inkEls) {
    journal.style(element, "transform", `translate(${dx}px, ${dy}px)`);
  }
  if (gesture.session) {
    flushDragDom(
      { journal, camera, activeInk, rig, selectionOverlay, showSnap },
      gesture.session,
      dx,
      dy,
      [],
    );
  }
  if (gesture.follow) {
    previewFollow(journal, gesture.follow, dx, dy, camera.z, activeInk, showSnap);
  }
}

export function applyEdgeBend(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "edge-bend" }>,
  world: Point,
): void {
  const bend = edgeBendAt(gesture.from, gesture.to, world);
  const patch =
    gesture.edge.routing === "straight" ? { bend, routing: "curved" as const } : { bend };
  ctx.markDragging();
  gesture.patch = patch;
  const paths = edgePaths(
    gesture.from,
    gesture.to,
    { ...gesture.edge, ...patch },
    7 / ctx.camera.z,
  );
  if (gesture.shaftEl) {
    ctx.journal.attr(gesture.shaftEl, "d", paths.shaft);
    if (paths.dash !== undefined) ctx.journal.attr(gesture.shaftEl, "stroke-dasharray", String(paths.dash));
  }
  if (gesture.arrowEl) ctx.journal.attr(gesture.arrowEl, "d", paths.head);
  if (gesture.midEl) {
    ctx.journal.attr(gesture.midEl, "cx", String(paths.mid.x));
    ctx.journal.attr(gesture.midEl, "cy", String(paths.mid.y));
  }
}

export function applyRigFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "rig" }>,
  world: Point,
  move: PendingMove,
): void {
  const dragLineEnd = (
    line: LineInk,
    end: LineEnd,
    targetWorld: Point,
    shiftKey: boolean,
    targetIndex: SnapTargetIndex,
  ): LineInk => {
    const point = shiftKey ? lineEnd(moveEndpoint(line, end, targetWorld, true), end) : targetWorld;
    const hit = shiftKey
      ? null
      : findSnapIndexed(
          point,
          targetIndex,
          SNAP_RADIUS_PX / ctx.camera.z,
          otherEndKey(line, end),
        );
    ctx.showSnap(hit ? [hit] : NO_HITS);
    return placeEndpoint(line, end, point, hit);
  };

  const computed = computeRigStep(gesture, world, move, dragLineEnd);
  if (!computed) return;
  const { next, readout } = computed;

  const nextSelectedCards: Card[] = [];
  const movedCardFrames = new Map<string, Frame>();
  for (const card of next.cards) {
    if (!gesture.cardIds.has(card.id)) continue;
    nextSelectedCards.push(card);
    movedCardFrames.set(card.id, card.frame);
    const element = gesture.dom.cardEls.get(card.id);
    if (element) {
      ctx.journal.style(element, "transform", `translate3d(${card.frame.x}px, ${card.frame.y}px, 0)`);
      ctx.journal.style(element, "width", `${card.frame.w}px`);
      ctx.journal.style(element, "height", `${card.frame.h}px`);
    }
  }

  const nextSelectedShapes = next.ink.filter((shape) => gesture.inkIds.has(shape.id));
  const updatedFollowers = computeRigFollowers(gesture.dom, nextSelectedCards, nextSelectedShapes);

  flushEdgeBindingsDom(
    ctx.journal,
    gesture.dom.edgeBindings,
    ctx.camera.z,
    (binding) =>
      binding.fromMoved
        ? (movedCardFrames.get(binding.edge.from) ?? binding.fromBase)
        : binding.fromBase,
    (binding) =>
      binding.toMoved ? (movedCardFrames.get(binding.edge.to) ?? binding.toBase) : binding.toBase,
  );

  if (gesture.dom.hiddenInkEls.length > 0) {
    for (const element of gesture.dom.hiddenInkEls) ctx.journal.style(element, "display", "none");
    ctx.activeInk?.setPreviewShapes([...nextSelectedShapes, ...updatedFollowers]);
  }

  flushRigPinnedNotes(gesture.dom, movedCardFrames, nextSelectedShapes, updatedFollowers, ctx.journal);

  if (updatedFollowers.length > 0) {
    const followerById = new Map(updatedFollowers.map((follower) => [follower.id, follower]));
    gesture.result = {
      ...next,
      ink: next.ink.map((shape) => followerById.get(shape.id) ?? shape),
    };
  } else {
    gesture.result = next;
  }
  ctx.rig?.setLive({ cards: nextSelectedCards, shapes: nextSelectedShapes, readout });
}

export function applyMoveFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "move" }>,
  world: Point,
  altKey: boolean,
): void {
  const dx = world.x - gesture.origin.x;
  const dy = world.y - gesture.origin.y;
  const zoom = ctx.camera.z;
  if (!gesture.moved && Math.hypot(dx, dy) * zoom < DRAG_SLOP_PX) return;
  if (!gesture.moved) {
    gesture.moved = true;
    ctx.markDragging();
    gesture.session = createMoveSession({
      world: ctx.worldEl,
      journal: ctx.journal,
      present: ctx.state.present(),
      anchorLayouts: ctx.anchorLayouts,
      cardIds: gesture.ids,
      inkIds: gesture.inkIds,
      carryRig: true,
    });
  }
  const session = gesture.session;
  if (!session) return;
  const moving = session.movingBounds;
  const snap = altKey
    ? { dx: 0, dy: 0, guides: [] }
    : snapMoveIndexed(
        { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h },
        session.snapIndex,
        SNAP_THRESHOLD_PX / zoom,
      );
  gesture.lastDx = dx + snap.dx;
  gesture.lastDy = dy + snap.dy;
  gesture.lastGuides = snap.guides;
  flushDragDom(
    {
      journal: ctx.journal,
      camera: ctx.camera,
      activeInk: ctx.activeInk,
      rig: ctx.rig,
      selectionOverlay: ctx.selectionOverlay,
      showSnap: ctx.showSnap,
    },
    session,
    gesture.lastDx,
    gesture.lastDy,
    gesture.lastGuides,
  );
}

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

export function applyDrawFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "draw" }>,
  world: Point,
): void {
  if (gesture.drawKind !== "stroke") {
    const excludeKey =
      gesture.startHit && targetKey(gesture.startHit.target.kind, gesture.startHit.target.id);
    gesture.endHit = gesture.targetIndex
      ? findSnapIndexed(world, gesture.targetIndex, SNAP_RADIUS_PX / ctx.camera.z, excludeKey)
      : null;
    const end = gesture.endHit?.point ?? world;
    gesture.x2 = end.x;
    gesture.y2 = end.y;
    if (gesture.targetIndex) {
      ctx.showSnap(
        [gesture.startHit, gesture.endHit].filter((hit): hit is SnapHit => hit !== null),
      );
    }
  }
  ctx.activeInk?.setDraft(materializeDraw(gesture, ctx.arrowPrefs));
}

export function applyEraseFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "erase" }>,
): void {
  const radius = ERASE_PX / ctx.camera.z;
  let result = gesture.result;
  for (const point of gesture.trail) {
    result = eraseAt(result, point, radius, { from: gesture.last, visual: gesture.visual });
    gesture.last = point;
  }
  gesture.trail.length = 0;
  if (result === gesture.result) return;
  gesture.result = result;
  ctx.state.setDraft(result);
}
