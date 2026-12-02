import { describe, expect, it } from "vitest";
import type { Card, Edge } from "../types";
import { branchCardIds, cardNeighborhood, filterCardIds, findDirectionalCard, orderCards } from "./cardOrder";

const card = (id: string, title: string, x: number, y = 60): Card => ({
  id,
  kind: "md",
  title,
  rev: 1,
  frame: { x, y, w: 560, h: 400 },
  order: "a0",
});

const edge = (from: string, to: string): Edge => ({ id: `${from}->${to}`, from, to });

describe("cardOrder", () => {
  it("walks a tree in pre-order using numeric prefixes before spatial coordinates", () => {
    const cards = [
      card("docs", "06 · Docs", 1400, 1080),
      card("apollo", "04 · Step 3: Apollo", 2080, 60),
      card("root", "01 · Overview", 40, 60),
      card("oauth", "02 · Step 1: OAuth", 720, 60),
      card("sdk", "03 · Step 2: SDK", 1400, 60),
      card("build", "07 · Build Plan", 40, 1080),
    ];
    const edges = [
      edge("root", "oauth"),
      edge("oauth", "sdk"),
      edge("sdk", "apollo"),
      edge("sdk", "docs"),
      edge("root", "build"),
    ];
    const ordered = orderCards(cards, edges);
    expect(ordered.map((o) => [o.card.id, o.depth, o.parentId])).toEqual([
      ["root", 0, null],
      ["oauth", 1, "root"],
      ["sdk", 2, "oauth"],
      ["apollo", 3, "sdk"],
      ["docs", 3, "sdk"],
      ["build", 1, "root"],
    ]);
  });

  it("orders unnumbered cards by row-band top-to-bottom, then left-to-right", () => {
    const cards = [
      card("b", "Right top", 800, 72),
      card("c", "Bottom left", 40, 600),
      card("a", "Left top", 40, 60),
    ];
    expect(orderCards(cards, []).map((o) => o.card.id)).toEqual(["a", "b", "c"]);
  });

  it("handles legacy cycles without looping or dropping cards", () => {
    const cards = [card("a", "A", 0, 0), card("b", "B", 600, 0)];
    const ordered = orderCards(cards, [edge("a", "b"), edge("b", "a")]);
    expect(ordered.map((o) => o.card.id)).toEqual(["a", "b"]);
  });

  it("computes clamped prev/next plus parent and children in cardNeighborhood", () => {
    const cards = [card("a", "01 · Root", 0), card("b", "02 · Child", 600), card("c", "03 · Leaf", 1200)];
    const ordered = orderCards(cards, [edge("a", "b"), edge("b", "c")]);

    const mid = cardNeighborhood(ordered, "b");
    expect(mid.index).toBe(1);
    expect(mid.total).toBe(3);
    expect(mid.prev?.card.id).toBe("a");
    expect(mid.next?.card.id).toBe("c");
    expect(mid.parent?.card.id).toBe("a");
    expect(mid.children.map((x) => x.card.id)).toEqual(["c"]);

    const first = cardNeighborhood(ordered, "a");
    expect(first.prev).toBeNull();
    expect(first.next?.card.id).toBe("b");

    const none = cardNeighborhood(ordered, null);
    expect(none.next?.card.id).toBe("a");
    expect(none.prev?.card.id).toBe("c");
  });

  it("navigates spatially and along tree branches with WASD / arrow directions", () => {
    const cards = [
      card("c1", "01 · Root", 40, 60),
      card("c2", "02 · Mid", 720, 60),
      card("c3", "03 · End", 1400, 60),
      card("c4", "04 · Child of Mid", 720, 600),
    ];
    const edges = [edge("c1", "c2"), edge("c2", "c3"), edge("c2", "c4")];

    expect(findDirectionalCard(cards, edges, null, "right")?.id).toBe("c1");
    expect(findDirectionalCard(cards, edges, "c1", "right")?.id).toBe("c2");
    expect(findDirectionalCard(cards, edges, "c2", "right")?.id).toBe("c3");
    expect(findDirectionalCard(cards, edges, "c2", "down")?.id).toBe("c4");
    expect(findDirectionalCard(cards, edges, "c4", "up")?.id).toBe("c2");
    expect(findDirectionalCard(cards, edges, "c2", "left")?.id).toBe("c1");
  });

  it("computes branchCardIds and token-matches filterCardIds", () => {
    const cards = [
      card("c1", "01 · Overview", 40, 60),
      card("c2", "02 · OAuth Flow", 720, 60),
      card("c3", "03 · SDK Client", 1400, 60),
    ];
    const edges = [edge("c1", "c2"), edge("c2", "c3")];

    expect([...(branchCardIds(cards, edges, "c1") ?? [])].sort()).toEqual(["c1", "c2"]);
    expect([...(branchCardIds(cards, edges, "c2") ?? [])].sort()).toEqual(["c1", "c2", "c3"]);
    expect(filterCardIds(cards, "")).toBeNull();
    expect([...(filterCardIds(cards, "oauth flow") ?? [])]).toEqual(["c2"]);
  });
});
