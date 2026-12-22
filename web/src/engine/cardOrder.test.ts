import { describe, expect, it } from "vitest";
import type { CanvasFrame, Card, Edge } from "../types";
import {
  branchCardIds,
  cardNeighborhood,
  excalidrawLayerFrames,
  filterCardIds,
  findDirectionalStop,
  orderBoardStops,
  orderCards,
} from "./cardOrder";

const card = (id: string, title: string, x: number, y = 60): Card => ({
  id,
  kind: "md",
  title,
  rev: 1,
  frame: { x, y, w: 560, h: 400 },
  order: 0,
});

const edge = (from: string, to: string): Edge => ({ id: `${from}->${to}`, from, to });
const frame = (id: string, name: string, x: number, y = 60, w = 800, h = 560): CanvasFrame => ({
  id,
  name,
  x,
  y,
  w,
  h,
});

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

    expect(findDirectionalStop(cards, edges, [], null, "right")?.id).toBe("c1");
    expect(findDirectionalStop(cards, edges, [], { kind: "card", id: "c1" }, "right")?.id).toBe("c2");
    expect(findDirectionalStop(cards, edges, [], { kind: "card", id: "c2" }, "right")?.id).toBe("c3");
    expect(findDirectionalStop(cards, edges, [], { kind: "card", id: "c2" }, "down")?.id).toBe("c4");
    expect(findDirectionalStop(cards, edges, [], { kind: "card", id: "c4" }, "up")?.id).toBe("c2");
    expect(findDirectionalStop(cards, edges, [], { kind: "card", id: "c2" }, "left")?.id).toBe("c1");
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

  it("steps back and forward across Excalidraw layer frames with arrow keys", () => {
    const frames = [
      frame("f2", "02 · Retry states", 960, 60),
      frame("f1", "01 · Request flow", 40, 60),
      frame("f3", "03 · Storage", 1880, 60),
    ];

    expect(orderBoardStops([], [], frames).map((s) => [s.kind, s.id])).toEqual([
      ["frame", "f1"],
      ["frame", "f2"],
      ["frame", "f3"],
    ]);

    expect(findDirectionalStop([], [], frames, null, "right")?.id).toBe("f1");
    expect(findDirectionalStop([], [], frames, null, "left")?.id).toBe("f3");
    expect(findDirectionalStop([], [], frames, { kind: "frame", id: "f1" }, "right")?.id).toBe("f2");
    expect(findDirectionalStop([], [], frames, { kind: "frame", id: "f2" }, "right")?.id).toBe("f3");
    expect(findDirectionalStop([], [], frames, { kind: "frame", id: "f3" }, "right")).toBeNull();
    expect(findDirectionalStop([], [], frames, { kind: "frame", id: "f3" }, "left")?.id).toBe("f2");
    expect(findDirectionalStop([], [], frames, { kind: "frame", id: "f2" }, "left")?.id).toBe("f1");
    expect(findDirectionalStop([], [], frames, { kind: "frame", id: "f1" }, "left")).toBeNull();
  });

  it("supports left/right stepping across vertical or stacked Excalidraw layers and Frame/Layer prefixes", () => {
    const vertical = [
      frame("l10", "Layer 10", 40, 1400),
      frame("l2", "Layer 2", 40, 720),
      frame("l1", "Layer 1", 40, 40),
    ];
    expect(orderBoardStops([], [], vertical).map((s) => s.id)).toEqual(["l1", "l2", "l10"]);
    expect(findDirectionalStop([], [], vertical, { kind: "frame", id: "l1" }, "right")?.id).toBe("l2");
    expect(findDirectionalStop([], [], vertical, { kind: "frame", id: "l2" }, "right")?.id).toBe("l10");
    expect(findDirectionalStop([], [], vertical, { kind: "frame", id: "l10" }, "left")?.id).toBe("l2");
    expect(findDirectionalStop([], [], vertical, { kind: "frame", id: "l1" }, "down")?.id).toBe("l2");
    expect(findDirectionalStop([], [], vertical, { kind: "frame", id: "l2" }, "up")?.id).toBe("l1");

    const stacked = [
      frame("s1", "Frame 1", 0, 0),
      frame("s2", "Frame 2", 0, 0),
      frame("s3", "Frame 3", 0, 0),
    ];
    expect(findDirectionalStop([], [], stacked, { kind: "frame", id: "s1" }, "right")?.id).toBe("s2");
    expect(findDirectionalStop([], [], stacked, { kind: "frame", id: "s2" }, "right")?.id).toBe("s3");
    expect(findDirectionalStop([], [], stacked, { kind: "frame", id: "s3" }, "left")?.id).toBe("s2");
  });

  it("interleaves cards and Excalidraw frames while skipping card-grouping frames", () => {
    const cards = [
      card("c1", "01 · Overview", 40, 60),
      card("c1b", "01b · Metrics", 40, 540),
      card("c4", "04 · API Diff", 2680, 60),
    ];
    const edges = [edge("c1", "c1b")];
    const groupFrame = frame("grp", "Overview group", 0, 0, 660, 1020);
    const f2 = frame("f2", "02 · Architecture", 760, 60);
    const f3 = frame("f3", "03 · Failure modes", 1720, 60);
    const allFrames = [groupFrame, f2, f3, f2];

    expect(excalidrawLayerFrames(cards, allFrames).map((f) => f.id)).toEqual(["f2", "f3"]);
    expect(orderBoardStops(cards, edges, allFrames).map((s) => `${s.kind}:${s.id}`)).toEqual([
      "card:c1",
      "card:c1b",
      "frame:f2",
      "frame:f3",
      "card:c4",
    ]);

    expect(findDirectionalStop(cards, edges, allFrames, { kind: "card", id: "c1" }, "right")).toMatchObject({
      kind: "frame",
      id: "f2",
    });
    expect(findDirectionalStop(cards, edges, allFrames, { kind: "frame", id: "f2" }, "right")).toMatchObject({
      kind: "frame",
      id: "f3",
    });
    expect(findDirectionalStop(cards, edges, allFrames, { kind: "frame", id: "f3" }, "right")).toMatchObject({
      kind: "card",
      id: "c4",
    });
    expect(findDirectionalStop(cards, edges, allFrames, { kind: "card", id: "c4" }, "left")).toMatchObject({
      kind: "frame",
      id: "f3",
    });
    // Stepping right from a manually selected card-grouping frame still glides spatially to the next stop.
    expect(findDirectionalStop(cards, edges, allFrames, { kind: "frame", id: "grp" }, "right")).toMatchObject({
      kind: "frame",
      id: "f2",
    });
  });
});
