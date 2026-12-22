import { describe, expect, it } from "vitest";
import type { AgentPrimitive, Board, Card, Mark, MarkTargetRef } from "../types";
import { edgeGeometry } from "./bindings";
import { toMark } from "./server-sync/wireDecode";
import { inkShapeBounds } from "./riggingGeometry";
import { cardNear, noteTargetAt } from "./noteTargets";
import {
  adoptServerMark,
  detachOrphanNotes,
  movedTargetNotes,
  noteFollower,
  noteOffsetFromWire,
  notePosition,
  noteWire,
  primitiveBounds,
  targetLookup,
} from "./notes";
import { targetBoundsOf } from "./notes.reference";

const card = (id: string, x: number, y: number, order = 0): Card => ({
  id,
  kind: "html",
  title: id,
  rev: 1,
  order,
  frame: { x, y, w: 200, h: 100 },
});
const arrowPrimitive: AgentPrimitive = { id: "p1", kind: "arrow", x: 900, y: 600, w: -100, h: -50, color: "#2f3cff" };
const framePrimitive: AgentPrimitive = { id: "p2", kind: "frame", x: 1500, y: 0, w: 200, h: 200, text: "Agent", color: "#2f3cff" };

const board: Board = {
  cards: [card("hero", 0, 0), card("notes", 600, 0, 1)],
  edges: [{ id: "hero->notes", from: "hero", to: "notes" }],
  ink: [
    { id: "r1", kind: "rect", seed: 1, x1: 0, y1: 300, x2: 120, y2: 380 },
    { id: "a1", kind: "arrow", seed: 2, x1: 300, y1: 500, x2: 400, y2: 500 },
  ],
  frames: [
    { id: "f1", name: "Group", x: 1000, y: 0, w: 300, h: 200 },
    { id: "f2", name: "Wrap", x: -50, y: -50, w: 900, h: 300 },
  ],
  primitives: [arrowPrimitive, framePrimitive],
  marks: [],
  seq: 1,
};

const refs: ReadonlyArray<MarkTargetRef> = [
  { kind: "card", id: "hero" },
  { kind: "shape", id: "r1" },
  { kind: "frame", id: "f1" },
  { kind: "edge", id: "hero->notes" },
  { kind: "primitive", id: "p1" },
];
const mid = edgeGeometry(board.cards[0]!.frame, board.cards[1]!.frame, board.edges[0]).mid;
const expectedBounds = [
  { x: 0, y: 0, w: 200, h: 100 },
  { x: 0, y: 300, w: 120, h: 80 },
  { x: 1000, y: 0, w: 300, h: 200 },
  { x: mid.x, y: mid.y, w: 0, h: 0 },
  { x: 800, y: 550, w: 100, h: 50 },
];

const pinned = (ref: MarkTargetRef, dx = 30, dy = 10): Mark => ({
  id: `m-${ref.kind}`,
  label: "#1",
  cardId: ref.kind === "card" ? ref.id : null,
  targetRef: ref,
  status: "open",
  note: { text: "x", dx, dy },
});

describe("targetBoundsOf", () => {
  it("measures only the requested edge and shares its midpoint across notes", () => {
    const measured: string[] = [];
    const edges = ["r1", "other"].map((id) => ({
      id,
      get from() {
        measured.push(id);
        return "hero";
      },
      to: "notes",
    }));
    const targets = targetLookup({ ...board, edges });
    expect(targets({ kind: "shape", id: "r1" })).toEqual(expectedBounds[1]);
    expect(measured).toEqual([]);
    const edge = { kind: "edge", id: "r1" } as const;
    expect(targets(edge)).toEqual(expectedBounds[3]);
    expect(targets(edge)).toEqual(expectedBounds[3]);
    expect(measured).toEqual(["r1"]);
  });

  it("bounds every pinnable object kind and nothing that is gone", () => {
    expect(refs.map((ref) => targetBoundsOf(board, ref))).toEqual(expectedBounds);
    expect(targetBoundsOf(board, { kind: "shape", id: "nope" })).toBeNull();
    expect(targetBoundsOf(board, { kind: "card", id: "nope" })).toBeNull();
    expect(targetBoundsOf({ ...board, primitives: undefined }, { kind: "primitive", id: "p1" })).toBeNull();
    expect(targetBoundsOf({ ...board, cards: [board.cards[0]!] }, { kind: "edge", id: "hero->notes" })).toBeNull();
    // Arrows pin to their arrowhead tip (zero-size box), so leaders start at the arrowhead and follow tip moves.
    expect(targetBoundsOf(board, { kind: "shape", id: "a1" })).toEqual({ x: 400, y: 500, w: 0, h: 0 });
  });

  it("normalizes primitives drawn up or left", () => {
    expect(primitiveBounds({ x: 10, y: 10, w: -4, h: 6 })).toEqual({ x: 6, y: 10, w: 4, h: 6 });
  });
});

describe("pinned notes across all five kinds", () => {
  const targets = targetLookup(board);

  it("ride their object's top-right corner and fall back to world space once it is gone", () => {
    refs.forEach((ref, i) => {
      const b = expectedBounds[i]!;
      expect(notePosition(pinned(ref), targets)).toEqual({ x: b.x + b.w + 30, y: b.y + 10 });
    });
    const empty = targetLookup({ cards: [], ink: [], frames: [], edges: [] });
    for (const ref of refs) expect(notePosition(pinned(ref), empty)).toEqual({ x: 30, y: 10 });
  });

  it("round-trips through the wire with the exact ref, keeping card notes on the older cardId-only shape", () => {
    refs.forEach((ref, i) => {
      const b = expectedBounds[i]!;
      const mark = pinned(ref);
      const wire = noteWire(mark, targets(ref));
      expect(wire.anchor).toEqual({ x: b.x + b.w + 30, y: b.y + 10 });
      expect(wire.target).toEqual(ref.kind === "card" ? { cardId: "hero", ...b } : { cardId: null, ...b, ref });
      expect(noteOffsetFromWire(ref, wire.anchor, wire.target)).toEqual({ dx: 30, dy: 10 });
      const back = toMark({ id: "m9", text: "x", ...wire });
      expect(back?.targetRef).toEqual(ref);
      expect(back?.note).toMatchObject({ dx: 30, dy: 10 });
    });
  });

  it("sends a note whose object is gone as a free-floating note", () => {
    expect(noteWire(pinned({ kind: "shape", id: "r1" }), null)).toEqual({
      anchor: { x: 30, y: 10 },
      target: { cardId: null, x: 30, y: 10, w: 0, h: 0 },
    });
  });

  it("reads a zero-size edge box as the edge midpoint, not a legacy card draft", () => {
    expect(noteOffsetFromWire({ kind: "edge", id: "a->b" }, { x: 50, y: 60 }, { x: 10, y: 20, w: 0, h: 0 })).toEqual({ dx: 40, dy: 40 });
  });

  it("parses free-floating and malformed refs from the wire", () => {
    expect(toMark({ id: "m1", text: "x", target: { cardId: null, x: 1, y: 2, w: 0, h: 0 }, anchor: { x: 1, y: 2 } })?.targetRef).toBeUndefined();
    expect(toMark({ id: "m1", text: "x", target: { cardId: null, ref: { kind: "blob", id: "q" } } })?.targetRef).toBeUndefined();
    expect(toMark({ id: "m1", text: "x", target: { cardId: "hero", x: 0, y: 0, w: 1, h: 1 } })?.targetRef).toEqual({ kind: "card", id: "hero" });
  });
});

describe("detachOrphanNotes", () => {
  it("frees notes whose object was deleted at their current world spot, for every kind", () => {
    const marks = refs.map((ref) => pinned(ref));
    const prev = { ...board, marks };
    const next = { ...prev, cards: [], ink: [], frames: [], edges: [], primitives: [] };
    const out = detachOrphanNotes(prev, next);
    out.marks.forEach((m, i) => {
      const b = expectedBounds[i]!;
      expect(m).toMatchObject({ cardId: null, targetRef: undefined, note: { text: "x", dx: b.x + b.w + 30, dy: b.y + 10 } });
      expect(notePosition(m, targetLookup(next))).toEqual({ x: b.x + b.w + 30, y: b.y + 10 });
    });
  });

  it("returns the same board when nothing pinned was removed", () => {
    const prev = { ...board, marks: [pinned({ kind: "shape", id: "r1" }), pinned({ kind: "shape", id: "ghost" })] };
    expect(detachOrphanNotes(prev, prev)).toBe(prev);
    const withoutGhostHost = { ...prev, frames: [] };
    expect(detachOrphanNotes(prev, withoutGhostHost)).toBe(withoutGhostHost);
    const marksOnly = { ...prev, marks: [...prev.marks] };
    expect(detachOrphanNotes(prev, marksOnly)).toBe(marksOnly);
    // Deleting an endpoint card detaches an edge note even if the edge entry itself was not dropped yet.
    const edgePrev = { ...board, marks: [pinned({ kind: "edge", id: "hero->notes" })] };
    const edgeOrphaned = detachOrphanNotes(edgePrev, { ...edgePrev, cards: [board.cards[0]!] });
    expect(edgeOrphaned.marks[0]).toMatchObject({ cardId: null, targetRef: undefined, note: { dx: mid.x + 30, dy: mid.y + 10 } });
    // The same holds when only the edges changed and one now points at a card the board never had.
    const rewired = { ...edgePrev, edges: [{ ...board.edges[0]!, id: "hero->notes", to: "ghost" }] };
    expect(detachOrphanNotes(edgePrev, rewired).marks[0]?.targetRef).toBeUndefined();
    // adoptServerMark returns the same board reference for dormant snapshots lacking the local mark.
    const serverMark: Mark = { id: "m99", label: "#m99", cardId: null, status: "open", note: { text: "ok", dx: 0, dy: 0 } };
    expect(adoptServerMark(prev, "local-missing", new Set(), serverMark)).toBe(prev);
  });
});

describe("live follow", () => {
  const targets = targetLookup(board);
  const none = { cards: new Set<string>(), ink: new Set<string>(), frames: new Set<string>() };

  it("moves notes pinned to a carried card, shape, or frame by the drag offset", () => {
    expect(noteFollower(board, targets, refs[0]!, { ...none, cards: new Set(["hero"]) })?.(5, 7)).toEqual({ x: 5, y: 7, w: 200, h: 100 });
    expect(noteFollower(board, targets, refs[1]!, { ...none, ink: new Set(["r1"]) })?.(5, 7)).toEqual({ x: 5, y: 307, w: 120, h: 80 });
    expect(noteFollower(board, targets, refs[2]!, { ...none, frames: new Set(["f1"]) })?.(5, 7)).toEqual({ x: 1005, y: 7, w: 300, h: 200 });
    for (const ref of refs) expect(noteFollower(board, targets, ref, none)).toBeNull();
    expect(noteFollower(board, targets, refs[4]!, { cards: new Set(["p1"]), ink: new Set(["p1"]), frames: new Set(["p1"]) })).toBeNull();
  });

  it("re-routes an edge note to the midpoint of the moved curve", () => {
    const follow = noteFollower(board, targets, refs[3]!, { ...none, cards: new Set(["notes"]) });
    const moved = edgeGeometry(board.cards[0]!.frame, { x: 600, y: 300, w: 200, h: 100 }, board.edges[0]).mid;
    expect(follow?.(0, 300)).toEqual({ x: moved.x, y: moved.y, w: 0, h: 0 });
    expect(noteFollower(board, targets, { kind: "edge", id: "x->y" }, { ...none, cards: new Set(["x"]) })).toBeNull();
  });

  it("lists server notes whose object moved or resized so their stored box gets re-synced", () => {
    const marks = [
      pinned({ kind: "shape", id: "r1" }),
      pinned({ kind: "frame", id: "f1" }),
      { ...pinned({ kind: "edge", id: "hero->notes" }), status: "resolved" as const },
      { id: "free", label: "#2", cardId: null, status: "open" as const, note: { text: "", dx: 0, dy: 0 } },
    ];
    const prev = { ...board, marks };
    const next = {
      ...prev,
      cards: [board.cards[0]!, card("notes", 600, 400, 1)],
      ink: [{ ...board.ink[0]!, x2: 160 } as Board["ink"][number], board.ink[1]!],
    };
    expect(movedTargetNotes(prev, next)).toEqual(["m-shape"]);
    expect(movedTargetNotes(prev, { ...prev, ink: [] })).toEqual([]);
    expect(inkShapeBounds(next.ink[0]!)).toEqual({ x: 0, y: 300, w: 160, h: 80 });
  });
});

describe("noteTargetAt", () => {
  const tol = 24;
  const at = (x: number, y: number) => noteTargetAt(board, { x, y }, tol);

  it("picks ink, then cards, then closed-shape insides, near cards, edges, agent primitives, and frames", () => {
    expect(at(0, 340)).toEqual({ kind: "shape", id: "r1" });
    expect(at(60, 340)).toEqual({ kind: "shape", id: "r1" });
    expect(at(350, 502)).toEqual({ kind: "shape", id: "a1" });
    // Clicking right past an arrow's tip within full tolerance still pins to the arrow.
    expect(at(418, 500)).toEqual({ kind: "shape", id: "a1" });
    expect(at(100, 50)).toEqual({ kind: "card", id: "hero" });
    expect(at(210, 50)).toEqual({ kind: "card", id: "hero" });
    expect(at(mid.x, mid.y)).toEqual({ kind: "edge", id: "hero->notes" });
    expect(at(850, 575)).toEqual({ kind: "primitive", id: "p1" });
    expect(at(1600, 100)).toEqual({ kind: "primitive", id: "p2" });
    expect(at(1000, 100)).toEqual({ kind: "frame", id: "f1" });
    expect(at(1150, 100)).toEqual({ kind: "frame", id: "f1" });
    expect(at(-2000, -2000)).toBeNull();
  });

  it("only catches a press deep inside a frame while the frame groups nothing", () => {
    expect(at(-50, 120)).toEqual({ kind: "frame", id: "f2" });
    expect(at(450, 200)).toBeNull();
  });

  it("finds the frontmost card within the pad", () => {
    expect(cardNear(board.cards, { x: 205, y: 50 }, 10)?.id).toBe("hero");
    expect(cardNear(board.cards, { x: 250, y: 50 }, 10)).toBeNull();
  });
});
