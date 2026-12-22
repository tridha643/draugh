import type { Card, Edge } from "../types";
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

export function compareSortable(a: SortableStop, b: SortableStop): number {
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

export function mainRevOf(cards: readonly Card[], { component }: Card): number | undefined {
  return component ? cards.find(({ id }) => id === component)?.rev : undefined;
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
