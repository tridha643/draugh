import type { CanvasFrame, Card, Edge } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { containsPoint, boundsCenter } from "./planeGeometry";
import { type CardNeighborhood, compareSortable, orderCards, cardNeighborhood } from "./cardOrder";

export type NavDirection = "up" | "down" | "left" | "right";

const DIR_VEC: Readonly<Record<NavDirection, { readonly x: number; readonly y: number }>> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  down: { x: 0, y: 1 },
  up: { x: 0, y: -1 },
};

const frameEnclosesCard = (frame: Bounds, card: Card): boolean => containsPoint(frame, boundsCenter(card.frame));

export type BoardNavStop =
  | { readonly kind: "card"; readonly id: string; readonly title: string; readonly bounds: Bounds }
  | { readonly kind: "frame"; readonly id: string; readonly title: string; readonly bounds: Bounds };

export interface ActiveNavStop {
  readonly kind: "card" | "frame";
  readonly id: string;
}

export function excalidrawLayerFrames(cards: readonly Card[], frames: readonly CanvasFrame[]): CanvasFrame[] {
  const seen = new Set<string>();
  const out: CanvasFrame[] = [];
  for (const frame of frames) {
    if (seen.has(frame.id)) continue;
    seen.add(frame.id);
    if (cards.some((card) => frameEnclosesCard(frame, card))) continue;
    out.push(frame);
  }
  return out;
}

const cardToStop = (card: Card): BoardNavStop => ({
  kind: "card",
  id: card.id,
  title: card.title,
  bounds: card.frame,
});

const frameToStop = (frame: CanvasFrame): BoardNavStop => ({
  kind: "frame",
  id: frame.id,
  title: frame.name,
  bounds: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
});

export function orderBoardStops(
  cards: readonly Card[],
  edges: readonly Edge[],
  frames: readonly CanvasFrame[],
): BoardNavStop[] {
  const ordered = orderCards(cards, edges);
  const layerFrames = excalidrawLayerFrames(cards, frames);
  if (layerFrames.length === 0) return ordered.map((entry) => cardToStop(entry.card));

  const units: Array<{ readonly anchor: BoardNavStop; readonly stops: BoardNavStop[] }> = [];
  for (const entry of ordered) {
    const stop = cardToStop(entry.card);
    if (entry.depth === 0 || units.length === 0) {
      units.push({ anchor: stop, stops: [stop] });
    } else {
      units[units.length - 1]!.stops.push(stop);
    }
  }
  for (const frame of layerFrames) {
    const stop = frameToStop(frame);
    units.push({ anchor: stop, stops: [stop] });
  }
  units.sort((a, b) => compareSortable(a.anchor, b.anchor));
  return units.flatMap((unit) => unit.stops);
}

const sameStop = (a: ActiveNavStop, b: ActiveNavStop): boolean => a.kind === b.kind && a.id === b.id;

function nearestStop(
  stops: readonly BoardNavStop[],
  from: BoardNavStop,
  dir: NavDirection,
  { parent, children }: Pick<CardNeighborhood, "parent" | "children">,
): BoardNavStop | null {
  const origin = boundsCenter(from.bounds);
  const vec = DIR_VEC[dir];
  const linkedCards = new Set([parent, ...children].map((linked) => linked?.card.id));
  let best: BoardNavStop | null = null;
  let bestScore = Infinity;
  for (const other of stops) {
    if (sameStop(other, from)) continue;
    const c = boundsCenter(other.bounds);
    const dx = c.x - origin.x;
    const dy = c.y - origin.y;
    const along = dx * vec.x + dy * vec.y;
    if (along <= 16) continue;
    const perp = Math.abs(dx * -vec.y + dy * vec.x);
    const boost = other.kind === "card" && linkedCards.has(other.id) ? 0.65 : 1;
    const score = (along + perp * 2.2) * boost;
    if (score < bestScore) {
      bestScore = score;
      best = other;
    }
  }
  return best;
}

function orderedStop(
  stops: readonly BoardNavStop[],
  index: number,
  dir: NavDirection,
  tree: Pick<CardNeighborhood, "parent" | "children">,
): BoardNavStop | null {
  if (dir === "right") return stops[index + 1] ?? null;
  if (dir === "left") return stops[index - 1] ?? null;
  const card = (dir === "up" ? tree.parent : tree.children[0])?.card;
  return card ? cardToStop(card) : null;
}

const farthestStop = (stops: readonly BoardNavStop[], dir: NavDirection): BoardNavStop | undefined =>
  dir === "left" || dir === "up" ? stops.at(-1) : stops[0];

export function findDirectionalStop(
  cards: readonly Card[],
  edges: readonly Edge[],
  frames: readonly CanvasFrame[],
  active: ActiveNavStop | null,
  dir: NavDirection,
): BoardNavStop | null {
  const stops = orderBoardStops(cards, edges, frames);
  const entryStop = farthestStop(stops, dir) ?? null;
  if (!entryStop || !active) return entryStop;

  const activeIdx = stops.findIndex((s) => sameStop(s, active));
  const from = stops[activeIdx] ?? frames.map(frameToStop).find((f) => sameStop(f, active));
  if (!from) return entryStop;

  const tree = cardNeighborhood(orderCards(cards, edges), from.kind === "card" ? from.id : null);
  const nearest = nearestStop(stops, from, dir, tree);
  if (nearest) return nearest;
  return activeIdx >= 0 ? orderedStop(stops, activeIdx, dir, tree) : entryStop;
}
