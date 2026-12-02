import type { Card, Edge, Frame } from "../types";
import { compareCards } from "./cardOrder";

/** Horizontal gap between sibling cards and columns in world units. */
export const TREE_COL_GAP = 120;
/** Vertical gap between parent row and child branch row in world units. */
export const TREE_ROW_GAP = 140;
/** Top-left origin for a tidied board layout. */
export const TREE_ORIGIN_X = 40;
export const TREE_ORIGIN_Y = 60;

interface TreeNode {
  readonly card: Card;
  readonly children: TreeNode[];
}

/**
 * Computes a clean, deterministic horizontal-spine tree layout:
 * - Each node's primary (first) child continues to its right along the same row (a readable horizontal spine).
 * - Secondary children (branches) hang cleanly below their parent, offset so sibling subtrees never overlap.
 * - Multiple roots stack vertically as separate clean bands.
 * Card widths and heights stay untouched; only `(x, y)` coordinates move.
 */
export function computeTreeLayout(cards: readonly Card[], edges: readonly Edge[]): ReadonlyMap<string, Frame> {
  if (cards.length === 0) return new Map();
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
  const build = (card: Card): TreeNode => {
    visited.add(card.id);
    const kids: TreeNode[] = [];
    for (const c of childrenOf.get(card.id) ?? []) {
      if (!visited.has(c.id)) kids.push(build(c));
    }
    return { card, children: kids };
  };

  const roots = cards.filter((c) => !parentOf.has(c.id)).sort(compareCards).map(build);
  for (const c of cards.filter((card) => !visited.has(card.id)).sort(compareCards)) {
    if (!visited.has(c.id)) roots.push(build(c));
  }

  const placed = new Map<string, Frame>();

  const overlapsExisting = (x: number, y: number, w: number, h: number): number | null => {
    let pushBottom: number | null = null;
    for (const r of placed.values()) {
      const hitX = x < r.x + r.w + TREE_COL_GAP && x + w + TREE_COL_GAP > r.x;
      const hitY = y < r.y + r.h + TREE_ROW_GAP && y + h + TREE_ROW_GAP > r.y;
      if (hitX && hitY) pushBottom = Math.max(pushBottom ?? 0, r.y + r.h + TREE_ROW_GAP);
    }
    return pushBottom;
  };

  /** Places a subtree anchored at `(x, y)` and returns its total bounding box `(w, h)`. */
  const placeSubtree = (node: TreeNode, x: number, y: number): { readonly w: number; readonly h: number } => {
    const f = node.card.frame;
    let cy = y;
    for (let guard = 0; guard < 16; guard++) {
      const nextY = overlapsExisting(x, cy, f.w, f.h);
      if (nextY === null) break;
      cy = nextY;
    }
    placed.set(node.card.id, { ...f, x: Math.round(x), y: Math.round(cy) });

    if (node.children.length === 0) return { w: f.w, h: cy - y + f.h };

    // First child continues the horizontal spine to the right; remaining children hang below as clean branches.
    const [spineChild, ...branchChildren] = node.children;
    let spineW = f.w;
    let spineH = cy - y + f.h;

    if (spineChild) {
      const spineBox = placeSubtree(spineChild, x + f.w + TREE_COL_GAP, cy);
      spineW = f.w + TREE_COL_GAP + spineBox.w;
      spineH = Math.max(spineH, cy - y + spineBox.h);
    }

    if (branchChildren.length === 0) return { w: spineW, h: spineH };

    let branchX = x;
    const branchY = cy + f.h + TREE_ROW_GAP;
    let maxBranchBottom = y + spineH;
    let maxRight = x + spineW;

    for (const branch of branchChildren) {
      const box = placeSubtree(branch, branchX, branchY);
      maxRight = Math.max(maxRight, branchX + box.w);
      maxBranchBottom = Math.max(maxBranchBottom, branchY + box.h);
      branchX += box.w + TREE_COL_GAP;
    }

    return { w: maxRight - x, h: maxBranchBottom - y };
  };

  // Unlinked root-only boards lay out cleanly in a single horizontal row (up to 5 per row) instead of a vertical stack.
  const allIsolated = roots.every((r) => r.children.length === 0) && roots.length > 1;
  if (allIsolated) {
    let curX = TREE_ORIGIN_X;
    for (const root of roots) {
      const f = root.card.frame;
      placed.set(root.card.id, { ...f, x: Math.round(curX), y: TREE_ORIGIN_Y });
      curX += f.w + TREE_COL_GAP;
    }
    return placed;
  }

  let curY = TREE_ORIGIN_Y;
  for (const root of roots) {
    const box = placeSubtree(root, TREE_ORIGIN_X, curY);
    curY += box.h + TREE_ROW_GAP;
  }
  return placed;
}
