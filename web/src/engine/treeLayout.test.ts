import { describe, expect, it } from "vitest";
import type { Card, Edge } from "../types";
import { computeTreeLayout, TREE_COL_GAP, TREE_ORIGIN_X, TREE_ORIGIN_Y, TREE_ROW_GAP } from "./treeLayout";

const card = (id: string, title: string, x: number, y: number, w = 560, h = 400): Card => ({
  id,
  kind: "md",
  title,
  rev: 1,
  frame: { x, y, w, h },
  order: "a0",
});

const edge = (from: string, to: string): Edge => ({ id: `${from}->${to}`, from, to });

describe("treeLayout", () => {
  it("lays out a spine horizontally with child branches cleanly below and zero overlaps", () => {
    const cards = [
      card("c1", "01 · Overview", 500, 900),
      card("c2", "02 · Step 1", 10, 40),
      card("c3", "03 · Step 2", 300, 700),
      card("c4", "04 · Branch A", 900, 10),
      card("c5", "05 · Branch B", 20, 20),
    ];
    const edges = [edge("c1", "c2"), edge("c2", "c3"), edge("c1", "c4"), edge("c2", "c5")];
    const layout = computeTreeLayout(cards, edges);

    expect(layout.get("c1")).toMatchObject({ x: TREE_ORIGIN_X, y: TREE_ORIGIN_Y });
    expect(layout.get("c2")).toMatchObject({ x: TREE_ORIGIN_X + 560 + TREE_COL_GAP, y: TREE_ORIGIN_Y });
    expect(layout.get("c3")).toMatchObject({ x: TREE_ORIGIN_X + (560 + TREE_COL_GAP) * 2, y: TREE_ORIGIN_Y });
    expect(layout.get("c4")).toMatchObject({ x: TREE_ORIGIN_X, y: TREE_ORIGIN_Y + 400 + TREE_ROW_GAP });
    expect(layout.get("c5")).toMatchObject({ x: TREE_ORIGIN_X + 560 + TREE_COL_GAP, y: TREE_ORIGIN_Y + 400 + TREE_ROW_GAP });

    // Verify pairwise non-overlap across every card.
    const frames = [...layout.values()];
    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        const a = frames[i]!;
        const b = frames[j]!;
        const sepX = a.x + a.w <= b.x || b.x + b.w <= a.x;
        const sepY = a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(sepX || sepY).toBe(true);
      }
    }
  });

  it("lays out unlinked cards in one clean horizontal row", () => {
    const cards = [card("b", "02 · Two", 900, 900), card("a", "01 · One", 10, 500)];
    const layout = computeTreeLayout(cards, []);
    expect(layout.get("a")).toMatchObject({ x: TREE_ORIGIN_X, y: TREE_ORIGIN_Y });
    expect(layout.get("b")).toMatchObject({ x: TREE_ORIGIN_X + 560 + TREE_COL_GAP, y: TREE_ORIGIN_Y });
  });
});
