import type { Card, Edge, Frame } from "../types";
import { orderCards } from "./cardOrder";

export const TREE_COL_GAP = 120;
export const TREE_ROW_GAP = 140;
export const TREE_ORIGIN_X = 40;
export const TREE_ORIGIN_Y = 60;

interface TreeNode {
  readonly card: Card;
  readonly children: TreeNode[];
}

export function computeTreeLayout(cards: readonly Card[], edges: readonly Edge[]): ReadonlyMap<string, Frame> {
  if (cards.length === 0) return new Map();
  const nodes = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  for (const { card, parentId } of orderCards(cards, edges)) {
    const node: TreeNode = { card, children: [] };
    nodes.set(card.id, node);
    (parentId === null ? roots : nodes.get(parentId)!.children).push(node);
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
