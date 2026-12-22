import type { CanvasFrame, Card, Edge } from "../types";
import type { Bounds } from "../../../src/domain/geo";

export interface OrderedCard {
  readonly card: Card;
  readonly index: number;
  readonly depth: number;
  readonly parentId: string | null;
  readonly childIds: readonly string[];
}

export interface CardNeighborhood {
  readonly current: OrderedCard | null;
  readonly index: number;
  readonly total: number;
  readonly prev: OrderedCard | null;
  readonly next: OrderedCard | null;
  readonly parent: OrderedCard | null;
  readonly children: readonly OrderedCard[];
}

interface TitleOrderKey {
  readonly num: number;
  readonly suffix: string;
}

const LEADING_NUM_RE = /^(?:(?:step|part|section|layer|frame|slide)\s+)?0*(\d+)([a-z])?(?=[\s·.:_-]|$)/i;
const ROW_BAND_PX = 140;

interface SortableStop {
  readonly id: string;
  readonly title: string;
  readonly bounds: Bounds;
}

function titleOrderKey(item: Pick<SortableStop, "id" | "title">): TitleOrderKey | null {
  for (const raw of [item.title.trim(), item.id.trim()]) {
    const m = LEADING_NUM_RE.exec(raw);
    if (m && m[1]) return { num: Number(m[1]), suffix: (m[2] ?? "").toLowerCase() };
  }
  return null;
}

function compareSortable(a: SortableStop, b: SortableStop): number {
  const ka = titleOrderKey(a);
  const kb = titleOrderKey(b);
  if (ka && kb) {
    if (ka.num !== kb.num) return ka.num - kb.num;
    if (ka.suffix !== kb.suffix) return ka.suffix.localeCompare(kb.suffix);
  } else if (ka || kb) {
    return ka ? -1 : 1;
  }
  const rowA = Math.round(a.bounds.y / ROW_BAND_PX);
  const rowB = Math.round(b.bounds.y / ROW_BAND_PX);
  if (rowA !== rowB) return rowA - rowB;
  if (a.bounds.x !== b.bounds.x) return a.bounds.x - b.bounds.x;
  if (a.bounds.y !== b.bounds.y) return a.bounds.y - b.bounds.y;
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
}

export function compareCards(a: Card, b: Card): number {
  return compareSortable(
    { id: a.id, title: a.title, bounds: a.frame },
    { id: b.id, title: b.title, bounds: b.frame },
  );
}

export function orderCards(cards: readonly Card[], edges: readonly Edge[]): OrderedCard[] {
  if (cards.length === 0) return [];
  const byId = new Map(cards.map((c) => [c.id, c]));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, Card[]>();

  for (const e of edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    if (parentOf.has(e.to)) continue;
    parentOf.set(e.to, e.from);
    const list = childrenOf.get(e.from);
    const child = byId.get(e.to)!;
    if (list) list.push(child);
    else childrenOf.set(e.from, [child]);
  }

  for (const list of childrenOf.values()) list.sort(compareCards);

  const visited = new Set<string>();
  const out: OrderedCard[] = [];

  const visit = (card: Card, depth: number, parentId: string | null): void => {
    if (visited.has(card.id)) return;
    visited.add(card.id);
    const kids = (childrenOf.get(card.id) ?? []).filter((k) => !visited.has(k.id));
    out.push({ card, index: out.length, depth, parentId, childIds: kids.map((k) => k.id) });
    for (const kid of kids) visit(kid, depth + 1, card.id);
  };

  const roots = cards.filter((c) => !parentOf.has(c.id)).sort(compareCards);
  for (const root of roots) visit(root, 0, null);

  if (visited.size < cards.length) {
    const rest = cards.filter((c) => !visited.has(c.id)).sort(compareCards);
    for (const c of rest) visit(c, 0, null);
  }

  return out;
}

export type NavDirection = "up" | "down" | "left" | "right";

const DIR_VEC: Readonly<Record<NavDirection, { readonly x: number; readonly y: number }>> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  down: { x: 0, y: 1 },
  up: { x: 0, y: -1 },
};

const boundsCenterOf = (b: Bounds) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

const frameEnclosesCard = (frame: Bounds, card: Card): boolean => {
  const c = boundsCenterOf(card.frame);
  return c.x >= frame.x && c.x <= frame.x + frame.w && c.y >= frame.y && c.y <= frame.y + frame.h;
};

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
  const origin = boundsCenterOf(from.bounds);
  const vec = DIR_VEC[dir];
  const linkedCards = new Set([parent, ...children].map((linked) => linked?.card.id));
  let best: BoardNavStop | null = null;
  let bestScore = Infinity;
  for (const other of stops) {
    if (sameStop(other, from)) continue;
    const c = boundsCenterOf(other.bounds);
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

export function branchCardIds(cards: readonly Card[], edges: readonly Edge[], activeId: string | null): ReadonlySet<string> | null {
  if (!activeId) return null;
  const ordered = orderCards(cards, edges);
  const nav = cardNeighborhood(ordered, activeId);
  if (!nav.current) return null;
  const ids = new Set<string>([activeId]);
  if (nav.parent) ids.add(nav.parent.card.id);
  for (const child of nav.children) ids.add(child.card.id);
  return ids;
}

export function filterCardIds(cards: readonly Card[], rawQuery: string): ReadonlySet<string> | null {
  const terms = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (terms.length === 0) return null;
  const hits = new Set<string>();
  for (const c of cards) {
    const hay = `${c.title} ${c.id}`.toLowerCase();
    if (terms.every((t) => hay.includes(t))) hits.add(c.id);
  }
  return hits;
}

export function cardNeighborhood(ordered: readonly OrderedCard[], activeId: string | null): CardNeighborhood {
  const total = ordered.length;
  if (total === 0) return { current: null, index: -1, total: 0, prev: null, next: null, parent: null, children: [] };
  const byId = new Map(ordered.map((o) => [o.card.id, o]));
  const current = activeId ? (byId.get(activeId) ?? null) : null;
  if (!current) {
    return {
      current: null,
      index: -1,
      total,
      prev: ordered[total - 1] ?? null,
      next: ordered[0] ?? null,
      parent: null,
      children: [],
    };
  }
  const prev = current.index > 0 ? (ordered[current.index - 1] ?? null) : null;
  const next = current.index < total - 1 ? (ordered[current.index + 1] ?? null) : null;
  const parent = current.parentId ? (byId.get(current.parentId) ?? null) : null;
  const children = current.childIds.map((id) => byId.get(id)).filter((o): o is OrderedCard => o !== undefined);
  return { current, index: current.index, total, prev, next, parent, children };
}
