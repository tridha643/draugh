import { SNAP_THRESHOLD_PX, snapMoveIndexed } from "../engine/alignmentGuides";
import { bringToFront, cardAt } from "../engine/cardMoves";
import { rebindMovedLines } from "../engine/lineBindings";
import { reconcileMovedAnchors } from "../engine/sectionAnchor";
import { SNAP_RADIUS_PX } from "../engine/snap";
import { editableInk, inkParent } from "../engine/structure";
import { nudgeSelection } from "../engine/translateSelection";
import type { Point } from "../../../src/domain/geo";
import { carriedKeys, lineIdsIn, withRig } from "./carriedItems";
import type { Gesture, GestureContext } from "./gestureTypes";
import { createMoveSession, flushDragDom } from "./moveSession";
import { DRAG_SLOP_PX } from "./pointerThresholds";

export function beginMove(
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
