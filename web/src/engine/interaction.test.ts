import { describe, expect, it } from "vitest";
import type { Board, Card, InkShape } from "../types";
import {
  addFrame,
  bucketFill,
  bringToFront,
  deleteFrame,
  deleteInk,
  fillStyleOf,
  frameContents,
  insideClosedShape,
  lassoSelect,
  moveFrame,
  nextFillStyle,
  nextFrameName,
  pointInPolygon,
  renameFrame,
  canRedo,
  canUndo,
  cardAt,
  changedFrames,
  commit,
  commitVersioned,
  createHistory,
  createSnapIndex,
  createVersionedHistory,
  eraseAt,
  frameEdgeAt,
  hitTestShape,
  historyShortcut,
  zoomShortcut,
  mapVersioned,
  marqueeSelect,
  MIN_CARD_SIZE,
  moveCards,
  normalizeRect,
  rebase,
  rebaseVersioned,
  redo,
  replacePresent,
  resizeFrame,
  snapMove,
  snapMoveIndexed,
  stackRanks,
  stepVersioned,
  undo,
} from "./interaction";

const card = (id: string, x: number, y: number, w = 100, h = 100, order = 0): Card => ({ id, kind: "html", title: id, rev: 1, order, frame: { x, y, w, h } });
const board = (cards: Card[], ink: InkShape[] = []): Board => ({ cards, frames: [], edges: [], marks: [], ink, seq: 0 });

const A = card("a", 0, 0, 100, 100, 0);
const B = card("b", 200, 0, 100, 100, 1);
const C = card("c", 0, 300, 100, 100, 2);

describe("marquee box-select", () => {
  it("normalizes a rectangle dragged in any direction", () => {
    expect(normalizeRect({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 40, h: 60 });
  });

  it("selects every card the marquee touches", () => {
    expect(marqueeSelect([A, B, C], { x: 50, y: 50, w: 200, h: 10 })).toEqual(["a", "b"]);
    expect(marqueeSelect([A, B, C], { x: 120, y: 120, w: 40, h: 40 })).toEqual([]);
  });

  it("cardAt picks the topmost card", () => {
    const top = card("top", 50, 50, 100, 100, 9);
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

  it("bringToFront raises above the top card and leaves DOM order alone", () => {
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
  const filled: InkShape = { ...rect, id: "rf", fillStyle: "hachure" };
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

  it("eraseAt removes a frame touched on its outline or title, never from deep inside", () => {
    const framed: Board = { ...board([]), frames: [{ id: "f", name: "Auth", x: 100, y: 100, w: 200, h: 100 }] };
    expect(eraseAt(framed, { x: 200, y: 150 }, 4)).toBe(framed);
    expect(eraseAt(framed, { x: 302, y: 150 }, 4).frames).toEqual([]);
    expect(eraseAt(framed, { x: 110, y: 90 }, 4).frames).toEqual([]);
    expect(eraseAt(framed, { x: 290, y: 90 }, 4)).toBe(framed);
  });
});

describe("frameEdgeAt", () => {
  const frames = [
    { id: "low", name: "Low", x: 0, y: 0, w: 400, h: 400 },
    { id: "top", name: "Top", x: 100, y: 100, w: 100, h: 100 },
  ];

  it("hits the topmost frame on each side and its title, within the tolerance", () => {
    expect(frameEdgeAt(frames, { x: 100, y: 150 }, 4)).toBe("top");
    expect(frameEdgeAt(frames, { x: 203, y: 150 }, 4)).toBe("top");
    expect(frameEdgeAt(frames, { x: 150, y: 97 }, 4)).toBe("top");
    expect(frameEdgeAt(frames, { x: 150, y: 204 }, 4)).toBe("top");
    expect(frameEdgeAt(frames, { x: 105, y: 88 }, 4)).toBe("top");
    expect(frameEdgeAt(frames, { x: 0, y: 300 }, 4)).toBe("low");
  });

  it("misses inside a frame, past the tolerance, and beside the title text", () => {
    expect(frameEdgeAt(frames, { x: 150, y: 150 }, 4)).toBeNull();
    expect(frameEdgeAt(frames, { x: 206, y: 150 }, 4)).toBeNull();
    expect(frameEdgeAt(frames, { x: 300, y: 300 }, 4)).toBeNull();
    expect(frameEdgeAt(frames, { x: 150, y: 120 - 40 }, 4)).toBeNull();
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

  it("versioned history reconciles dormant snapshots only on undo/redo and preserves stack order on rebaseVersioned", () => {
    type State = { readonly local: number; readonly remote: number };
    type Remote = { readonly remoteEpoch: number };
    const EMPTY_REMOTE: Remote = { remoteEpoch: 0 };
    let reconcileCalls = 0;
    const reconcile = (snap: State, snapVersion: number, ref: State, remote: Remote): State => {
      reconcileCalls += 1;
      return remote.remoteEpoch > snapVersion ? { ...snap, remote: ref.remote } : snap;
    };

    let h = createVersionedHistory<State, Remote>({ local: 0, remote: 0 }, EMPTY_REMOTE);
    for (let i = 1; i <= 5; i++) h = commitVersioned(h, { local: i, remote: 0 }, 3);
    expect(h.past.map((e) => e.value.local)).toEqual([2, 3, 4]);
    expect(canUndo(h)).toBe(true);
    expect(canRedo(h)).toBe(false);
    expect(commitVersioned(h, h.present)).toBe(h);

    // Remote update advances present and version without touching dormant past snapshots.
    const pastBefore = h.past;
    h = replacePresent(h, { ...h.present, remote: 99 }, { remoteEpoch: h.version + 1 }, true);
    expect(h.past).toBe(pastBefore);
    expect(reconcileCalls).toBe(0);
    expect(replacePresent(h, h.present)).toBe(h);

    // Stepping undo reconciles only the single popped snapshot.
    h = stepVersioned(h, "undo", reconcile);
    expect(reconcileCalls).toBe(1);
    expect(h.present).toEqual({ local: 4, remote: 99 });
    expect(canRedo(h)).toBe(true);

    // Stepping redo back to an already-current snapshot skips reconciliation completely.
    h = stepVersioned(h, "redo", reconcile);
    expect(reconcileCalls).toBe(1);
    expect(h.present).toEqual({ local: 5, remote: 99 });

    // mapVersioned preserves each snapshot's remote version and identity on no-op.
    expect(mapVersioned(h, (s) => s)).toBe(h);
    const mapped = mapVersioned(h, (s) => ({ ...s, local: s.local + 10 }));
    expect(mapped.present).toEqual({ local: 15, remote: 99 });
    expect(mapped.past.map((e) => [e.value.local, e.version])).toEqual([[12, 0], [13, 0], [14, 1]]);

    // rebaseVersioned materializes stale snapshots in stack order (backwards from present) and resets remote.
    type SetState = { readonly items: readonly string[] };
    type SetRemote = { readonly addedEpoch: number };
    const setReconcile = (snap: SetState, snapVersion: number, ref: SetState, r: SetRemote): SetState => {
      if (r.addedEpoch <= snapVersion || !ref.items.includes("r") || snap.items.includes("r")) return snap;
      return { items: [...snap.items, "r"] };
    };
    let sh = createVersionedHistory<SetState, SetRemote>({ items: ["a"] }, { addedEpoch: 0 });
    sh = commitVersioned(sh, { items: ["a", "b"] });
    sh = replacePresent(sh, { items: ["a", "b", "r"] }, { addedEpoch: 1 }, true);
    // User locally removes remote item "r" at version 1; past[1] still holds "r" at version 1.
    sh = commitVersioned(sh, { items: ["a", "b"] });
    const materialized = rebaseVersioned(sh, (s) => s, setReconcile, { addedEpoch: 0 });
    expect(materialized.past.map((e) => e.value.items)).toEqual([["a", "r"], ["a", "b", "r"]]);
    expect(materialized.present.items).toEqual(["a", "b"]);
    expect(materialized.remote).toEqual({ addedEpoch: 0 });
  });

  it("maps keyboard shortcuts", () => {
    const k = { metaKey: true, ctrlKey: false, shiftKey: false };
    expect(historyShortcut({ ...k, key: "z" })).toBe("undo");
    expect(historyShortcut({ ...k, key: "Z", shiftKey: true })).toBe("redo");
    expect(historyShortcut({ key: "y", metaKey: false, ctrlKey: true, shiftKey: false })).toBe("redo");
    expect(historyShortcut({ ...k, metaKey: false, key: "z" })).toBeNull();
  });

  it("maps ⌘/Ctrl + / - / 0 to canvas zoom and leaves plain 0 to the Erase tool", () => {
    const meta = { metaKey: true, ctrlKey: false };
    const ctrl = { metaKey: false, ctrlKey: true };
    expect(zoomShortcut({ ...meta, key: "=", code: "Equal" })).toBe(1);
    expect(zoomShortcut({ ...meta, key: "+", code: "Equal" })).toBe(1);
    expect(zoomShortcut({ ...ctrl, key: "Unidentified", code: "NumpadAdd" })).toBe(1);
    expect(zoomShortcut({ ...ctrl, key: "x", code: "Equal" })).toBe(1);
    expect(zoomShortcut({ ...meta, key: "-", code: "Minus" })).toBe(-1);
    expect(zoomShortcut({ ...meta, key: "_", code: "Minus" })).toBe(-1);
    expect(zoomShortcut({ ...ctrl, key: "x", code: "NumpadSubtract" })).toBe(-1);
    expect(zoomShortcut({ ...ctrl, key: "x", code: "Minus" })).toBe(-1);
    expect(zoomShortcut({ ...meta, key: "0", code: "Digit0" })).toBe(0);
    expect(zoomShortcut({ ...ctrl, key: "x", code: "Numpad0" })).toBe(0);
    expect(zoomShortcut({ ...ctrl, key: "x", code: "Digit0" })).toBe(0);
    expect(zoomShortcut({ metaKey: false, ctrlKey: false, key: "0", code: "Digit0" })).toBeNull();
    expect(zoomShortcut({ metaKey: false, ctrlKey: false, key: "=", code: "Equal" })).toBeNull();
    expect(zoomShortcut({ ...meta, key: "a", code: "KeyA" })).toBeNull();
  });

  it("changedFrames reports only moved or restacked cards", () => {
    const before = board([A, B]);
    const after = moveCards(before, new Set(["b"]), 5, 0);
    expect(changedFrames(before, after)).toEqual([{ card: after.cards[1], zIndex: 1, geomChanged: true }]);
  });

  it("changedFrames sends dense integer zIndex for a raised card and every card it passed, marking rank-only shifts", () => {
    const C = card("c", 400, 0, 100, 100, 2);
    const before = board([A, B, C]);
    const after = bringToFront(before, new Set(["a"]));
    expect(changedFrames(before, after).map(({ card: c, zIndex, geomChanged }) => [c.id, zIndex, geomChanged])).toEqual([
      ["a", 2, false],
      ["b", 0, false],
      ["c", 1, false],
    ]);
    expect(changedFrames(after, after)).toEqual([]);
  });
});

type Rough = Extract<InkShape, { x1: number }>;
const rough = (id: string, kind: "rect" | "diamond" | "ellipse", x1: number, y1: number, x2: number, y2: number): Rough => ({ id, seed: 1, kind, x1, y1, x2, y2 });

describe("diamond", () => {
  const d = rough("d", "diamond", 0, 0, 100, 60);

  it("hit-tests its four edges, not its bounding box corners", () => {
    expect(hitTestShape(d, { x: 25, y: 15 }, 2)).toBe(true);
    expect(hitTestShape(d, { x: 2, y: 2 }, 2)).toBe(false);
    expect(hitTestShape(d, { x: 50, y: 30 }, 2)).toBe(false);
    expect(hitTestShape({ ...d, fillStyle: "solid" }, { x: 50, y: 30 }, 2)).toBe(true);
  });

  it("is erasable by the scrub eraser", () => {
    expect(eraseAt(board([], [d]), { x: 75, y: 15 }, 3).ink).toEqual([]);
  });

  it("insideClosedShape uses the L1 diamond, L2 ellipse and box rect", () => {
    expect(insideClosedShape(d, { x: 50, y: 30 })).toBe(true);
    expect(insideClosedShape(d, { x: 8, y: 8 })).toBe(false);
    expect(insideClosedShape(rough("e", "ellipse", 0, 0, 100, 100), { x: 10, y: 10 })).toBe(false);
    expect(insideClosedShape(rough("r", "rect", 0, 0, 100, 100), { x: 10, y: 10 })).toBe(true);
    expect(insideClosedShape({ id: "l", seed: 1, kind: "line", x1: 0, y1: 0, x2: 10, y2: 10 }, { x: 5, y: 5 })).toBe(false);
  });
});

describe("bucketFill", () => {
  it("cycles none → hachure → cross-hatch → solid → none on the topmost closed shape", () => {
    const under = rough("under", "rect", 0, 0, 200, 200);
    const top = rough("top", "diamond", 50, 50, 150, 150);
    let b = board([], [under, top]);
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      b = bucketFill(b, { x: 100, y: 100 });
      const s = b.ink[1];
      if (s?.kind === "diamond") seen.push(fillStyleOf(s));
    }
    expect(seen).toEqual(["hachure", "cross-hatch", "solid", "none"]);
    expect(b.ink[0]).toBe(under);
  });

  it("falls through to the shape underneath", () => {
    const under: InkShape = { ...rough("r", "rect", 0, 0, 200, 200), fillStyle: "hachure" };
    const next = bucketFill(board([], [under, rough("e", "ellipse", 150, 150, 200, 200)]), { x: 10, y: 10 });
    expect(next.ink[0]).toMatchObject({ fillStyle: "cross-hatch" });
  });

  it("returns the same board when nothing closed is under the point", () => {
    const b = board([], [rough("r", "rect", 0, 0, 10, 10)]);
    expect(bucketFill(b, { x: 50, y: 50 })).toBe(b);
    expect(nextFillStyle("solid")).toBe("none");
  });
});

describe("lasso", () => {
  const tri = [
    { x: 0, y: 0 },
    { x: 400, y: 0 },
    { x: 0, y: 400 },
  ];

  it("ray-casts points against a polygon", () => {
    expect(pointInPolygon({ x: 50, y: 50 }, tri)).toBe(true);
    expect(pointInPolygon({ x: 300, y: 300 }, tri)).toBe(false);
  });

  it("selects cards and ink whose centers are enclosed", () => {
    const ink = [rough("in", "rect", 10, 10, 30, 30), rough("out", "rect", 380, 380, 400, 400)];
    expect(lassoSelect(board([A, B, C], ink), tri)).toEqual({ cards: ["a", "b"], ink: ["in"] });
    expect(lassoSelect(board([A]), tri.slice(0, 2))).toEqual({ cards: [], ink: [] });
  });

  it("deletes selected ink", () => {
    const b = board([], [rough("x", "rect", 0, 0, 1, 1)]);
    expect(deleteInk(b, new Set(["x"])).ink).toEqual([]);
    expect(deleteInk(b, new Set(["nope"]))).toBe(b);
  });
});

describe("canvas frames", () => {
  it("numbers frames, renames and deletes them", () => {
    let b = addFrame(board([]), "f1", { x: 0, y: 0, w: 100, h: 100 });
    b = addFrame(b, "f2", { x: 0, y: 0, w: 10, h: 10 });
    expect(b.frames.map((f) => f.name)).toEqual(["Frame 1", "Frame 2"]);
    expect(nextFrameName([{ id: "x", name: "Frame 9", x: 0, y: 0, w: 1, h: 1 }])).toBe("Frame 10");
    expect(renameFrame(b, "f1", "  Hero  ").frames[0]?.name).toBe("Hero");
    expect(renameFrame(b, "f1", "   ")).toBe(b);
    expect(deleteFrame(b, "f1").frames.map((f) => f.id)).toEqual(["f2"]);
    expect(deleteFrame(b, "zzz")).toBe(b);
  });

  it("moves a frame together with the cards and ink it groups", () => {
    const ink: InkShape[] = [
      rough("r", "rect", 10, 10, 20, 20),
      { id: "s", seed: 1, kind: "stroke", size: 2, points: [[40, 40, 0.5], [60, 60, 0.5]] },
      { id: "t", seed: 1, kind: "text", x: 80, y: 80, text: "hi", size: 10 },
      rough("far", "rect", 900, 900, 910, 910),
    ];
    let b = addFrame(board([A, B], ink), "f", { x: -10, y: -10, w: 150, h: 150 });
    expect(frameContents(b, b.frames[0]!)).toEqual({ cards: ["a"], ink: ["r", "s", "t"] });
    b = moveFrame(b, "f", 100, 50);
    expect(b.frames[0]).toMatchObject({ x: 90, y: 40 });
    expect(b.cards.map((c) => [c.frame.x, c.frame.y])).toEqual([
      [100, 50],
      [200, 0],
    ]);
    expect(b.ink[0]).toMatchObject({ x1: 110, y1: 60 });
    expect(b.ink[1]).toMatchObject({ points: [[140, 90, 0.5], [160, 110, 0.5]] });
    expect(b.ink[2]).toMatchObject({ x: 180, y: 130 });
    expect(b.ink[3]).toBe(ink[3]);
    expect(moveFrame(b, "f", 0, 0)).toBe(b);
  });

  it("moves a curved arrow's control point with its endpoints when its frame is dragged", () => {
    const curved: InkShape = { id: "c", seed: 1, kind: "arrow", x1: 10, y1: 10, x2: 90, y2: 10, curve: { x: 50, y: 60 }, routing: "curved" };
    const b = moveFrame(addFrame(board([], [curved]), "f", { x: 0, y: 0, w: 100, h: 100 }), "f", 100, 50);
    expect(b.ink[0]).toEqual({ ...curved, parentId: "f", x1: 110, y1: 60, x2: 190, y2: 60, curve: { x: 150, y: 110 } });
  });
});

describe("eraser and bucket hit-testing as drawn", () => {
  const line = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<Rough> = {}): InkShape => ({ id, seed: 1, kind: "line", x1, y1, x2, y2, ...extra }) as InkShape;
  const thinStroke: InkShape = { id: "s", seed: 1, kind: "stroke", size: 1, points: [[0, 100, 0.5], [400, 100, 0.5]] };

  it("a fast swipe erases the thin line between two pointer samples", () => {
    const b = board([], [thinStroke]);
    expect(eraseAt(b, { x: 200, y: 160 }, 4)).toBe(b);
    expect(eraseAt(b, { x: 200, y: 160 }, 4, { from: { x: 200, y: 40 } }).ink).toEqual([]);
  });

  it("a swipe across a frame outline erases the frame", () => {
    const framed = addFrame(board([]), "f", { x: 100, y: 100, w: 200, h: 100 });
    expect(eraseAt(framed, { x: 320, y: 150 }, 4)).toBe(framed);
    expect(eraseAt(framed, { x: 320, y: 150 }, 4, { from: { x: 280, y: 150 } }).frames).toEqual([]);
  });

  it("erases a rotated shape where it is drawn, not where its unrotated box was", () => {
    const bar: InkShape = { ...rough("r", "rect", 0, 0, 200, 20), rotation: Math.PI / 2 };
    const b = board([], [bar]);
    expect(eraseAt(b, { x: 20, y: 0 }, 2)).toBe(b);
    expect(eraseAt(b, { x: 90, y: -50 }, 2).ink).toEqual([]);
  });

  it("erases a curved arrow on its bow and an elbow on its legs, never the empty box corner", () => {
    const curved = line("c", 0, 0, 200, 0, { kind: "arrow", curve: { x: 100, y: 100 }, routing: "curved" });
    const elbow = line("e", 0, 300, 200, 400, { kind: "arrow", routing: "elbow" });
    const b = board([], [curved, elbow]);
    expect(eraseAt(b, { x: 100, y: 0 }, 3)).toBe(b);
    expect(eraseAt(b, { x: 40, y: 320 }, 2)).toBe(b);
    expect(eraseAt(b, { x: 100, y: 50 }, 3).ink.map((s) => s.id)).toEqual(["e"]);
    expect(eraseAt(b, { x: 100, y: 350 }, 2).ink.map((s) => s.id)).toEqual(["c"]);
  });

  it("erases card-anchored ink at its scrolled spot, matched back to the stored shape by id", () => {
    const stored: InkShape = { ...rough("a", "rect", 0, 0, 100, 50), cardId: "card" };
    // The card scrolled 300 units: the shape is drawn 300 higher than its stored coordinates.
    const drawn: InkShape = { ...stored, y1: -300, y2: -250 };
    const b = board([], [stored]);
    expect(eraseAt(b, { x: 50, y: 0 }, 2, { visual: [drawn] })).toBe(b);
    expect(eraseAt(b, { x: 50, y: -300 }, 2, { visual: [drawn] }).ink).toEqual([]);
    // Scrolled out of the card's viewport: hidden, so not in the drawn pool, so not erasable.
    expect(eraseAt(b, { x: 50, y: 0 }, 2, { visual: [] })).toBe(b);
  });

  it("bucket fill un-rotates the point and fills the stored shape behind the drawn one", () => {
    const slab: InkShape = { ...rough("r", "rect", 0, 0, 200, 20), rotation: Math.PI / 2 };
    expect(insideClosedShape(slab, { x: 100, y: -60 })).toBe(true);
    expect(insideClosedShape(slab, { x: 20, y: 10 })).toBe(false);
    const b = board([], [slab]);
    expect(bucketFill(b, { x: 20, y: 10 })).toBe(b);
    expect(bucketFill(b, { x: 100, y: -60 }).ink[0]).toMatchObject({ id: "r", fillStyle: "hachure" });
    const stored = rough("s", "rect", 0, 0, 100, 100);
    const drawn = { ...stored, y1: -300, y2: -200 };
    const anchored = board([], [stored]);
    expect(bucketFill(anchored, { x: 50, y: 50 }, [drawn])).toBe(anchored);
    expect(bucketFill(anchored, { x: 50, y: -250 }, [drawn]).ink[0]).toMatchObject({ id: "s", fillStyle: "hachure" });
  });
});
