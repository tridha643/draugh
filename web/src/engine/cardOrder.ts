import type { Card, Edge } from "../types";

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

const LEADING_NUM_RE = /^(?:(?:step|part|section)\s+)?0*(\d+)([a-z])?(?=[\s·.:_-]|$)/i;
/** Vertical tolerance (world px) for grouping cards into the same reading row. */
const ROW_BAND_PX = 140;

function titleOrderKey(card: Pick<Card, "id" | "title">): TitleOrderKey | null {
  for (const raw of [card.title.trim(), card.id.trim()]) {
    const m = LEADING_NUM_RE.exec(raw);
    if (m && m[1]) return { num: Number(m[1]), suffix: (m[2] ?? "").toLowerCase() };
  }
  return null;
}

/** Natural reading comparator: explicit numeric prefixes first, then row-band top→bottom, left→right, then title/id. */
export function compareCards(a: Card, b: Card): number {
  const ka = titleOrderKey(a);
  const kb = titleOrderKey(b);
  if (ka && kb) {
    if (ka.num !== kb.num) return ka.num - kb.num;
    if (ka.suffix !== kb.suffix) return ka.suffix.localeCompare(kb.suffix);
  } else if (ka || kb) {
    return ka ? -1 : 1;
  }
  const rowA = Math.round(a.frame.y / ROW_BAND_PX);
  const rowB = Math.round(b.frame.y / ROW_BAND_PX);
  if (rowA !== rowB) return rowA - rowB;
  if (a.frame.x !== b.frame.x) return a.frame.x - b.frame.x;
  if (a.frame.y !== b.frame.y) return a.frame.y - b.frame.y;
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
}

/**
 * Deterministic tree pre-order across a board's cards and lineage edges.
 * Roots and sibling branches are ordered by `compareCards`, and legacy cycles/multi-parent edges
 * are handled safely so every card appears exactly once.
 */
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

  // Fallback for any disconnected legacy cycle so no card is ever dropped.
  if (visited.size < cards.length) {
    const rest = cards.filter((c) => !visited.has(c.id)).sort(compareCards);
    for (const c of rest) visit(c, 0, null);
  }

  return out;
}

/** Resolves prev/next (clamped) plus tree parent/children around `activeId`. */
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
