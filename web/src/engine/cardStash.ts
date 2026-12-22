import type { ArrowBinding, Board, Card, Edge, InkShape } from "../types";
import { removeCards } from "./server-sync/boardMerge";

/** Cards taken off the board while their delete can still be undone, with what leaves alongside them. */
export interface CardStash {
  readonly ids: ReadonlySet<string>;
  readonly cards: readonly Card[];
  /** Lineage edges touching a stashed card. */
  readonly edges: readonly Edge[];
  /** Arrow ends glued to a stashed card, by ink id. */
  readonly bindings: ReadonlyMap<string, { readonly start?: ArrowBinding; readonly end?: ArrowBinding }>;
}

type BoundInk = Extract<InkShape, { readonly startBinding?: ArrowBinding }>;

const hasEnds = (s: InkShape): s is BoundInk => s.kind === "line" || s.kind === "arrow";

/** Everything `removeCards` and the binding invariant would drop for `ids`; null when none of them are on the board. */
export function stashCards(board: Board, ids: ReadonlySet<string>): CardStash | null {
  const cards = board.cards.filter((c) => ids.has(c.id));
  if (cards.length === 0) return null;
  const gone = new Set(cards.map((c) => c.id));
  const onGone = (b: ArrowBinding | undefined): ArrowBinding | undefined => (b?.targetKind === "card" && gone.has(b.targetId) ? b : undefined);
  const bindings = new Map<string, { start?: ArrowBinding; end?: ArrowBinding }>();
  for (const s of board.ink) {
    if (!hasEnds(s)) continue;
    const start = onGone(s.startBinding);
    const end = onGone(s.endBinding);
    if (start || end) bindings.set(s.id, { ...(start ? { start } : {}), ...(end ? { end } : {}) });
  }
  return { ids: gone, cards, edges: board.edges.filter((e) => gone.has(e.from) || gone.has(e.to)), bindings };
}

/** The board without the stashed cards and their edges. */
export const hideStash = (board: Board, stash: CardStash | null): Board => (stash ? removeCards(board, stash.ids) : board);

/**
 * Puts a stash back: cards the board lacks, edges whose two ends exist again, and arrow ends that are still loose.
 * An end the human re-glued elsewhere in the meantime keeps its new binding.
 */
export function restoreStash(board: Board, stash: CardStash): Board {
  const have = new Set(board.cards.map((c) => c.id));
  const cards = [...board.cards, ...stash.cards.filter((c) => !have.has(c.id))];
  const live = new Set(cards.map((c) => c.id));
  const known = new Set(board.edges.map((e) => e.id));
  const edges = [...board.edges, ...stash.edges.filter((e) => !known.has(e.id) && live.has(e.from) && live.has(e.to))];
  const ink = board.ink.map((s) => {
    const b = stash.bindings.get(s.id);
    if (!b || !hasEnds(s)) return s;
    const startBinding = s.startBinding ?? b.start;
    const endBinding = s.endBinding ?? b.end;
    return { ...s, ...(startBinding ? { startBinding } : {}), ...(endBinding ? { endBinding } : {}) };
  });
  return { ...board, cards, edges, ink };
}
