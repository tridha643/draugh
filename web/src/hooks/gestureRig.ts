import type { RigReadout } from "./canvasHandles";
import type { DomJournal } from "../engine/gesture";
import {
  isLineInk,
  lineEnd,
  otherEndKey,
  placeEndpoint,
  type LineEnd,
  type LineInk,
} from "../engine/lineBindings";
import { editWaypoint, moveEndpoint } from "../engine/lineHandles";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { shiftSectionAnchor } from "../engine/sectionAnchor";
import { resizeSelection } from "../engine/resizeSelection";
import { isWaypoint, type EndpointHandle, type RigHandle } from "../engine/rigHandles";
import { rotateSelection } from "../engine/rotateSelection";
import { lockResizedHeights } from "../engine/sizing";
import { findSnapIndexed, SNAP_RADIUS_PX, type SnapTargetIndex } from "../engine/snap";
import type { Board, Card, Frame, InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";
import { withRig } from "./carriedItems";
import { flushEdgeBindingsDom } from "./dragEdges";
import { NO_HITS } from "./emptyCollections";
import type { Gesture, GestureContext, PendingMove } from "./gestureTypes";
import { computeRigFollowers, flushRigPinnedNotes, movedEdgeEnd, movedEdgeStart } from "./rigDomBindings";

type DragLineEnd = (
  line: LineInk,
  end: LineEnd,
  world: Point,
  shiftKey: boolean,
  targetIndex: SnapTargetIndex,
) => LineInk;

interface RigStep {
  readonly next: Board;
  readonly readout: RigReadout | null;
}

const isLineHandle = (handle: RigHandle): handle is EndpointHandle =>
  handle === "start" || handle === "end" || handle === "mid" || isWaypoint(handle);

function computeLineStep(
  gesture: Extract<Gesture, { kind: "rig" }>,
  handle: EndpointHandle,
  world: Point,
  shiftKey: boolean,
  dragLineEnd: DragLineEnd,
): RigStep | null {
  const base = gesture.base;
  const line = base.ink.find((shape) => gesture.inkIds.has(shape.id));
  if (!line || !isLineInk(line)) return null;
  const bends = handle === "mid" || isWaypoint(handle);
  const moved = gesture.insertPoint
    ? editWaypoint(line, handle, world, true)
    : bends
      ? moveEndpoint(line, handle, world, shiftKey)
      : dragLineEnd(line, handle, world, shiftKey, gesture.dom.targetIndex);
  const next: Board = {
    ...base,
    ink: base.ink.map((shape) => (shape.id === line.id ? moved : shape)),
  };
  const readout: RigReadout | null =
    gesture.insertPoint || bends
      ? null
      : { kind: "angle", rad: Math.atan2(moved.y2 - moved.y1, moved.x2 - moved.x1) };
  return { next, readout };
}

export function computeRigStep(
  gesture: Extract<Gesture, { kind: "rig" }>,
  world: Point,
  move: PendingMove,
  dragLineEnd: DragLineEnd,
): RigStep | null {
  const base = gesture.base;
  if (isLineHandle(gesture.handle)) {
    return computeLineStep(gesture, gesture.handle, world, move.shiftKey, dragLineEnd);
  }
  const selectionInput = {
    cards: base.cards,
    shapes: base.ink,
    selectedCardIds: gesture.cardIds,
    selectedInkIds: gesture.inkIds,
    startPointer: gesture.origin,
    pointer: world,
  };
  if (gesture.handle === "rotate") {
    const rotated = rotateSelection({ ...selectionInput, shiftKey: move.shiftKey });
    return { next: withRig(base, rotated), readout: { kind: "angle", rad: rotated.angle } };
  }
  const resized = resizeSelection({
    ...selectionInput,
    handle: gesture.handle,
    shiftKey: move.shiftKey,
    altKey: move.altKey,
  });
  return {
    next: lockResizedHeights(base, withRig(base, resized), gesture.handle),
    readout: { kind: "size", w: resized.bounds.w, h: resized.bounds.h },
  };
}

function placeRigCard(journal: DomJournal, element: HTMLElement | undefined, frame: Frame): void {
  if (!element) return;
  journal.style(element, "transform", `translate(${frame.x}px, ${frame.y}px)`);
  journal.style(element, "width", `${frame.w}px`);
  journal.style(element, "height", `${frame.h}px`);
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
    placeRigCard(ctx.journal, gesture.dom.cardEls.get(card.id), card.frame);
  }

  const nextSelectedShapes = next.ink.filter((shape) => gesture.inkIds.has(shape.id));
  const updatedFollowers = computeRigFollowers(gesture.dom, nextSelectedCards, nextSelectedShapes);

  flushEdgeBindingsDom(
    ctx.journal,
    gesture.dom.edgeBindings,
    ctx.camera.z,
    (binding) => movedEdgeStart(binding, movedCardFrames),
    (binding) => movedEdgeEnd(binding, movedCardFrames),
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

function resizedShape(before: InkShape, after: InkShape, cardShift: Point | undefined): InkShape {
  if (!after.sectionAnchor) return after;
  const start = inkShapeBounds(before);
  const end = inkShapeBounds(after);
  const dx = end.x - start.x - (cardShift?.x ?? 0);
  const dy = end.y - start.y - (cardShift?.y ?? 0);
  return { ...after, sectionAnchor: shiftSectionAnchor(after.sectionAnchor, dx, dy) };
}

export function commitRigGesture(
  ctx: GestureContext,
  { base, cardIds, inkIds, result }: Extract<Gesture, { kind: "rig" }>,
): void {
  if (!result) return;
  const present = ctx.state.present();
  const frames = new Map(result.cards.map((card) => [card.id, card.frame]));
  const shifts = new Map<string, Point>();
  for (const { id, frame } of base.cards) {
    const next = frames.get(id);
    if (next && cardIds.has(id)) shifts.set(id, { x: next.x - frame.x, y: next.y - frame.y });
  }
  const shapes = new Map<string, InkShape>();
  for (const [index, shape] of result.ink.entries()) {
    if (!inkIds.has(shape.id)) continue;
    const shift = shape.cardId ? shifts.get(shape.cardId) : undefined;
    shapes.set(shape.id, resizedShape(base.ink[index]!, shape, shift));
  }
  ctx.state.commitBoard({
    ...present,
    cards: present.cards.map((card) => (cardIds.has(card.id) ? { ...card, frame: frames.get(card.id) ?? card.frame } : card)),
    ink: present.ink.map((shape) => shapes.get(shape.id) ?? shape),
  });
}
