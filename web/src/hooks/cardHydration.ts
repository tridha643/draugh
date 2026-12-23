import { isSafari } from "../engine/device";
import { boundsIntersect } from "../engine/planeGeometry";
import type { Card } from "../types";
import type { Bounds } from "../../../src/domain/geo";

export const LARGE_BOARD_CARDS = 20;
const LIVE_BOARD_MAX = 100;
const HYDRATE_BATCH = 12;
export const HYDRATE_IDLE_BATCH = 2;
const HYDRATE_WARM_MAX = 60;
const MAX_IDLE_LIVE_PAGES = 4;
const HYDRATE_OVERSCAN_RATIO = 0.3;

const hydratesOnSight = (card: Card): boolean => !["x-post", "image", "trace"].includes(card.kind);

// why: Safari runs out of memory, and other browsers redo every live page's layers on each frame of an animation.
export const showsPictures = (cards: readonly Card[]): boolean => isSafari() || cards.filter(hydratesOnSight).length > LIVE_BOARD_MAX;

const mountNext = (mounted: ReadonlySet<string>, pending: readonly string[], size: number) => ({
  ids: new Set([...mounted, ...pending.slice(0, size)]),
  more: pending.length > size,
});

export function nextHydrationBatch(
  cards: readonly Card[], mounted: ReadonlySet<string>, view: Bounds, focused: ReadonlySet<string>,
  size = HYDRATE_BATCH, warm = false,
) {
  const ids = new Set<string>();
  const visible: string[] = [];
  const nearby: string[] = [];
  const distant: string[] = [];
  const dx = view.w * HYDRATE_OVERSCAN_RATIO;
  const dy = view.h * HYDRATE_OVERSCAN_RATIO;
  const overscan = { x: view.x - dx, y: view.y - dy, w: view.w + 2 * dx, h: view.h + 2 * dy };
  for (const card of cards) {
    if (!hydratesOnSight(card)) continue;
    if (cards.length < LARGE_BOARD_CARDS || mounted.has(card.id) || focused.has(card.id)) ids.add(card.id);
    else if (boundsIntersect(card.frame, view)) visible.push(card.id);
    else if (boundsIntersect(card.frame, overscan)) nearby.push(card.id);
    else distant.push(card.id);
  }
  const pending = visible.concat(nearby);
  const warmRoom = warm ? Math.max(0, HYDRATE_WARM_MAX - ids.size - pending.length) : 0;
  return mountNext(ids, pending.concat(distant.slice(0, warmRoom)), size);
}

// why: a Card whose snapshot can't be drawn would stay blank, but turning a whole zoomed-out Board live would use up the memory.
export function livePagesZoomedOut(
  cards: readonly Card[], missing: ReadonlySet<string>, view: Bounds, focused: ReadonlySet<string>,
): ReadonlySet<string> {
  const blank = cards.filter((card) => missing.has(card.id) && boundsIntersect(card.frame, view));
  return new Set([...focused, ...blank.slice(0, MAX_IDLE_LIVE_PAGES).map((card) => card.id)]);
}

export function livePagesInView(
  cards: readonly Card[], mounted: ReadonlySet<string>, view: Bounds, focused: ReadonlySet<string>,
): ReadonlySet<string> {
  const pages = cards.filter(hydratesOnSight);
  const wanted = pages.filter((card) => focused.has(card.id) || boundsIntersect(card.frame, view)).map((card) => card.id);
  const onBoard = new Set(pages.map((card) => card.id));
  const idle = [...mounted].filter((id) => onBoard.has(id) && !wanted.includes(id));
  return new Set([...idle.slice(-MAX_IDLE_LIVE_PAGES), ...wanted]);
}
