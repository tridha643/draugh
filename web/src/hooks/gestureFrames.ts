import type { PointerEvent as ReactPointerEvent } from "react";
import { addFrame, itemsInFrame, MIN_FRAME_SIZE, moveFrame } from "../engine/canvasFrames";
import { bringToFront } from "../engine/cardMoves";
import { withoutCarried } from "../engine/gesture";
import { normalizeRect } from "../engine/planeGeometry";
import { frameDescendants, parentState } from "../engine/structure";
import type { Board } from "../types";
import type { Point } from "../../../src/domain/geo";
import { inkElementsOf, queryFrameEl } from "./canvasElements";
import { carriedKeys } from "./carriedItems";
import { planFollow, previewFollow } from "./dragFollowers";
import { flushNoteDom, noteBindingsFor } from "./dragNotes";
import type { Gesture, GestureContext } from "./gestureTypes";
import { createMoveSession, flushDragDom } from "./moveSession";
import { newId } from "./newIds";
import { DRAG_SLOP_PX } from "./pointerThresholds";

type FrameMove = Extract<Gesture, { kind: "frame-move" }>;

export function startFrameDrag(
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

function frameElementsOf(
  worldEl: HTMLElement | null,
  frames: Board["frames"],
  moving: ReadonlySet<string>,
): FrameMove["frameEls"] {
  return frames.flatMap((frame) => {
    const el = moving.has(frame.id) ? queryFrameEl(worldEl, frame.id) : null;
    if (!el) return [];
    const clip = worldEl?.querySelector<SVGRectElement>(`[data-frame-clip="${CSS.escape(frame.id)}"]`) ?? null;
    return [{ el, base: frame, clip }];
  });
}

function liftFrame(ctx: GestureContext, gesture: FrameMove): void {
  const { state, worldEl, journal, anchorLayouts } = ctx;
  gesture.moved = true;
  ctx.markDragging();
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
  gesture.frameEls = frameElementsOf(worldEl, gesture.base.frames, moving);
  gesture.inkEls = withoutCarried(inkElementsOf(worldEl, inside.ink), gesture.session?.ink ?? []);
  gesture.notes = noteBindingsFor(worldEl, baseBoard, {
    cards: new Set(),
    ink: new Set(inside.ink),
    frames: moving,
  });
  state.draggingRef.current = cardIds;
}

export function applyFrameMove(
  ctx: GestureContext,
  gesture: FrameMove,
  world: Point,
): void {
  const { camera, journal, activeInk, rig, selectionOverlay, showSnap } = ctx;
  const dx = world.x - gesture.origin.x;
  const dy = world.y - gesture.origin.y;
  if (!gesture.moved && Math.hypot(dx, dy) * camera.z < DRAG_SLOP_PX) return;
  if (!gesture.moved) liftFrame(ctx, gesture);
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

export function commitFrameMoveGesture(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "frame-move" }>,
): void {
  if (!gesture.moved) return;
  const carried = new Set(gesture.session?.cards.map((card) => card.id));
  ctx.state.commitBoard(moveFrame(bringToFront(ctx.state.present(), carried), gesture.id, gesture.dx, gesture.dy));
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
