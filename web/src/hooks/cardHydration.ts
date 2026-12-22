import { boundsIntersect } from "../engine/planeGeometry";
import type { Card } from "../types";
import type { Bounds } from "../../../src/domain/geo";

export const LARGE_BOARD_CARDS = 20;
const HYDRATE_BATCH = 12;
const HYDRATE_OVERSCAN_RATIO = 0.3;

const hydratesOnSight = (card: Card): boolean =>
  card.kind !== "x-post" && card.kind !== "image" && card.kind !== "trace";

export function nextHydrationBatch(
  cards: readonly Card[], mounted: ReadonlySet<string>, view: Bounds, focused: ReadonlySet<string>,
) {
  const ids = new Set<string>();
  const visible: string[] = [];
  const nearby: string[] = [];
  const dx = view.w * HYDRATE_OVERSCAN_RATIO;
  const dy = view.h * HYDRATE_OVERSCAN_RATIO;
  const overscan = { x: view.x - dx, y: view.y - dy, w: view.w + 2 * dx, h: view.h + 2 * dy };
  for (const card of cards) {
    if (!hydratesOnSight(card)) continue;
    if (cards.length < LARGE_BOARD_CARDS || mounted.has(card.id) || focused.has(card.id)) ids.add(card.id);
    else if (boundsIntersect(card.frame, view)) visible.push(card.id);
    else if (boundsIntersect(card.frame, overscan)) nearby.push(card.id);
  }
  const pending = visible.concat(nearby);
  for (const id of pending.slice(0, HYDRATE_BATCH)) ids.add(id);
  return { ids, more: pending.length > HYDRATE_BATCH };
}
