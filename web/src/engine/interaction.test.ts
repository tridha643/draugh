import { describe, expect, it } from "vitest";
import type { Board, Card, InkShape } from "../types";
import {
  bringToFront,
  canRedo,
  canUndo,
  cardAt,
  changedFrames,
  commit,
  createHistory,
  createSnapIndex,
  eraseAt,
  hitTestShape,
  historyShortcut,
  marqueeSelect,
  MIN_CARD_SIZE,
  moveCards,
  normalizeRect,
  rebase,
  redo,
  resizeFrame,
  snapMove,
  snapMoveIndexed,
  stackRanks,
  undo,
} from "./interaction";

const card = (id: string, x: number, y: number, w = 100, h = 100, order = "a0"): Card => ({ id, kind: "html", title: id, rev: 1, order, frame: { x, y, w, h } });
const board = (cards: Card[], ink: InkShape[] = []): Board => ({ cards, edges: [], marks: [], ink, seq: 0 });

const A = card("a", 0, 0, 100, 100, "a0");
const B = card("b", 200, 0, 100, 100, "a1");
const C = card("c", 0, 300, 100, 100, "a2");

describe("marquee box-select", () => {
  it("normalizes a rectangle dragged in any direction", () => {
    expect(normalizeRect({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 40, h: 60 });
  });

  it("selects every card the marquee touches", () => {
    expect(marqueeSelect([A, B, C], { x: 50, y: 50, w: 200, h: 10 })).toEqual(["a", "b"]);
    expect(marqueeSelect([A, B, C], { x: 120, y: 120, w: 40, h: 40 })).toEqual([]);
  });

  it("cardAt picks the topmost card", () => {
    const top = card("top", 50, 50, 100, 100, "a9");
    expect(cardAt([A, top], { x: 60, y: 60 })?.id).toBe("top");
    expect(cardAt([A, top], { x: 500, y: 500 })).toBeNull();
  });
});

describe("multi-select drag", () => {
  it("moves only the selected cards", () => {
    const next = moveCards(board([A, B, C]), new Set(["a", "c"]), 10, -5);
    expect(next.cards.map((c) => [c.frame.x, c.frame.y])).toEqual([
      [10, -5],
      [200, 0],
      [10, 295],
    ]);
  });

  it("returns the same board for a zero move", () => {
    const b = board([A]);
    expect(moveCards(b, new Set(["a"]), 0, 0)).toBe(b);
  });

  it("bringToFront raises with fractional keys and leaves DOM order alone", () => {
    const b = board([A, B, C]);
    const raised = bringToFront(b, new Set(["a"]));
    expect(raised.cards.map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(stackRanks(raised.cards).get("a")).toBe(3);
    expect(bringToFront(raised, new Set(["a"]))).toBe(raised);
  });
});

describe("4-corner resize", () => {
  const f = { x: 100, y: 100, w: 200, h: 100 };

  it("pins the opposite corner", () => {
    expect(resizeFrame(f, "se", 20, 10)).toEqual({ x: 100, y: 100, w: 220, h: 110 });
    expect(resizeFrame(f, "nw", 20, 10)).toEqual({ x: 120, y: 110, w: 180, h: 90 });
    expect(resizeFrame(f, "ne", 20, -10)).toEqual({ x: 100, y: 90, w: 220, h: 110 });
    expect(resizeFrame(f, "sw", -20, 10)).toEqual({ x: 80, y: 100, w: 220, h: 110 });
  });

  it("never collapses below the minimum size or flips", () => {
    const tiny = resizeFrame(f, "nw", 1000, 1000);
    expect(tiny.w).toBe(MIN_CARD_SIZE);
    expect(tiny.h).toBe(MIN_CARD_SIZE);
    expect(tiny.x + tiny.w).toBe(300);
    expect(tiny.y + tiny.h).toBe(200);
  });
});

describe("alignment snap guides", () => {
  const target = { x: 200, y: 0, w: 100, h: 100 };

  it("snaps a left edge within the threshold and emits a guide", () => {
    const r = snapMove({ x: 204, y: 300, w: 50, h: 50 }, [target], 6);
    expect(r.dx).toBe(-4);
    expect(r.guides).toContainEqual({ axis: "x", at: 200, from: 0, to: 350 });
  });

  it("snaps centers too", () => {
    const r = snapMove({ x: 500, y: 23, w: 50, h: 50 }, [target], 6);
    expect(r.dy).toBe(2);
    expect(r.guides[0]?.axis).toBe("y");
  });

  it("ignores targets beyond the threshold", () => {
    expect(snapMove({ x: 410, y: 410, w: 10, h: 10 }, [target], 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it("prefers the closest candidate", () => {
    const r = snapMove({ x: 297, y: 500, w: 10, h: 10 }, [target, { x: 296, y: 900, w: 10, h: 10 }], 6);
    expect(r.dx).toBe(-1);
  });

  it("pre-indexed snapMoveIndexed matches snapMove across repeated drag frames", () => {
    const targets = [target, { x: 500, y: 200, w: 120, h: 80 }];
    const idx = createSnapIndex(targets);
    const probes = [
      { x: 204, y: 300, w: 50, h: 50 },
      { x: 500, y: 23, w: 50, h: 50 },
      { x: 410, y: 410, w: 10, h: 10 },
      { x: 558, y: 238, w: 10, h: 10 },
    ];
    for (const p of probes) {
      expect(snapMoveIndexed(p, idx, 6)).toEqual(snapMove(p, targets, 6));
    }
  });
});

describe("scrub eraser", () => {
  const stroke: InkShape = { id: "s", kind: "stroke", seed: 1, size: 4, points: [[0, 0, 0.5], [100, 0, 0.5]] };
  const rect: InkShape = { id: "r", kind: "rect", seed: 2, x1: 200, y1: 200, x2: 300, y2: 260 };
  const filled: InkShape = { ...rect, id: "rf", fill: true };
  const oval: InkShape = { id: "o", kind: "ellipse", seed: 3, x1: 0, y1: 300, x2: 100, y2: 400 };
  const arrow: InkShape = { id: "a", kind: "arrow", seed: 4, x1: 0, y1: 500, x2: 100, y2: 600 };

  it("hit-tests freehand strokes near the path", () => {
    expect(hitTestShape(stroke, { x: 50, y: 6 }, 5)).toBe(true);
    expect(hitTestShape(stroke, { x: 50, y: 30 }, 5)).toBe(false);
  });

  it("hits rough rectangles on the outline, inside only when filled", () => {
    expect(hitTestShape(rect, { x: 250, y: 202 }, 4)).toBe(true);
    expect(hitTestShape(rect, { x: 250, y: 230 }, 4)).toBe(false);
    expect(hitTestShape(filled, { x: 250, y: 230 }, 4)).toBe(true);
  });

  it("hits ellipses on the rim and arrows along the shaft", () => {
    expect(hitTestShape(oval, { x: 50, y: 301 }, 4)).toBe(true);
    expect(hitTestShape(oval, { x: 50, y: 350 }, 4)).toBe(false);
    expect(hitTestShape(arrow, { x: 50, y: 551 }, 4)).toBe(true);
  });

  it("eraseAt removes only what it touches", () => {
    const b = board([], [stroke, rect, oval]);
    expect(eraseAt(b, { x: 50, y: 0 }, 4).ink.map((s) => s.id)).toEqual(["r", "o"]);
    expect(eraseAt(b, { x: 900, y: 900 }, 4)).toBe(b);
  });
});

describe("⌘Z / ⌘⇧Z command stack", () => {
  it("undoes and redoes snapshots", () => {
    let h = createHistory(1);
    h = commit(h, 2);
    h = commit(h, 3);
    expect(canUndo(h)).toBe(true);
    h = undo(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(true);
    h = redo(h);
    expect(h.present).toBe(3);
  });

  it("clears redo on a new commit and ignores no-op commits", () => {
    let h = commit(commit(createHistory("a"), "b"), "c");
    h = undo(h);
    h = commit(h, "d");
    expect(canRedo(h)).toBe(false);
    expect(commit(h, h.present)).toBe(h);
    expect(undo(createHistory(0))).toEqual(createHistory(0));
  });

  it("caps history length", () => {
    let h = createHistory(0);
    for (let i = 1; i <= 10; i++) h = commit(h, i, 3);
    expect(h.past).toEqual([7, 8, 9]);
  });

  it("rebase applies remote changes to every snapshot", () => {
    const h = undo(commit(commit(createHistory(1), 2), 3));
    expect(rebase(h, (n) => n * 10)).toEqual({ past: [10], present: 20, future: [30] });
  });

  it("maps keyboard shortcuts", () => {
    const k = { metaKey: true, ctrlKey: false, shiftKey: false };
    expect(historyShortcut({ ...k, key: "z" })).toBe("undo");
    expect(historyShortcut({ ...k, key: "Z", shiftKey: true })).toBe("redo");
    expect(historyShortcut({ key: "y", metaKey: false, ctrlKey: true, shiftKey: false })).toBe("redo");
    expect(historyShortcut({ ...k, metaKey: false, key: "z" })).toBeNull();
  });

  it("changedFrames reports only moved or restacked cards", () => {
    const before = board([A, B]);
    const after = moveCards(before, new Set(["b"]), 5, 0);
    expect(changedFrames(before, after).map((c) => c.id)).toEqual(["b"]);
  });
});
