import { selectionBounds } from "../engine/inkShapeBounds";
import { containsPoint } from "../engine/planeGeometry";
import type { Point } from "../../../src/domain/geo";
import type { Gesture, GestureContext, GestureOf } from "./gestureTypes";
import { TAP_SLOP_PX } from "./pointerThresholds";

export const withinTapSlop = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) < TAP_SLOP_PX;

export const cardIdAt = (target: EventTarget | null): string | undefined =>
  target instanceof Element ? target.closest<HTMLElement>("[data-card-id]")?.dataset.cardId : undefined;

export function touchGrabsSelection(ctx: GestureContext, target: EventTarget | null, world: Point, viewportW: number): boolean {
  const el = target instanceof Element ? target : null;
  if (el?.closest("[data-edge-mid]")) return true;
  const frameLabel = el?.closest<HTMLElement>("[data-frame-label]")?.dataset.frameLabel;
  if (frameLabel) return frameLabel === ctx.selection.selectedFrame;
  const box = selectionBounds(ctx.selectedCards, ctx.selectedShapes);
  if (!box || !containsPoint(box, world)) return false;
  const fillsScreen = box.w * ctx.camera.z > viewportW * 0.9;
  return !fillsScreen;
}

// why: a note or toolbar keeps the press of a finger that lands on it, but its moves still reach the canvas.
export const isOtherFinger = (gesture: Gesture, event: { readonly pointerType: string; readonly pointerId: number }, touches: ReadonlyMap<number, Point>): boolean =>
  gesture.kind === "pan" && event.pointerType === "touch" && !touches.has(event.pointerId);

export const isTouchWobble = (gesture: Gesture, pointerType: string, screen: Point, start: Point): boolean =>
  pointerType === "touch" &&
  (gesture.kind === "move" || gesture.kind === "frame-move") &&
  !gesture.moved &&
  withinTapSlop(screen, start);

export const tappedCardId = (gesture: GestureOf["move"], pointerType: string): string | undefined =>
  pointerType === "touch" && !gesture.moved && gesture.ids.size === 1 ? [...gesture.ids][0] : undefined;
