import type { Bounds, Point } from "../../../src/domain/geo";
import type { RigItem } from "./rigShapes";
import { boundsIntersect, boundsCenter, pointInPolygon, isInsideBox } from "./planeGeometry";
import { parentState } from "./structure";
import type { Board } from "../types";
import { inkShapeBounds } from "./inkShapeBounds";

export function selectInMarquee(
  cards: readonly RigItem[],
  shapes: readonly { id: string; bounds: Bounds; clip: Bounds | undefined }[],
  marquee: Bounds,
): { readonly cardIds: string[]; readonly inkIds: string[] } {
  const cardIds: string[] = [];
  const inkIds: string[] = [];
  for (const card of cards) {
    if (boundsIntersect(card.frame, marquee)) cardIds.push(card.id);
  }
  for (const shape of shapes) {
    const { clip } = shape;
    if (clip && (clip.w <= 0 || clip.h <= 0 || !boundsIntersect(clip, marquee))) continue;
    if (boundsIntersect(shape.bounds, marquee)) inkIds.push(shape.id);
  }
  return { cardIds, inkIds };
}

export interface LassoHit {
  readonly cards: string[];
  readonly ink: string[];
}

export function lassoSelect(board: Board, polygon: readonly Point[]): LassoHit {
  if (polygon.length < 3) return { cards: [], ink: [] };
  return {
    cards: board.cards
      .filter((card) => pointInPolygon(boundsCenter(card.frame), polygon))
      .map((card) => card.id),
    ink: board.ink
      .filter((shape) => {
        const center = boundsCenter(inkShapeBounds(shape));
        return isInsideBox(parentState(board.frames, shape).clip, center) && pointInPolygon(center, polygon);
      })
      .map((shape) => shape.id),
  };
}
