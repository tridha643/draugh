import { describe, expect, it } from "vitest";
import {
  agentBadge,
  agentPasteBlock,
  arrowNoteSpot,
  clampNoteSize,
  clearNoteSpot,
  findNote,
  isTone,
  noteKey,
  leaderPath,
  loadNoteTone,
  nextNotePosition,
  NOTE_GAP,
  NOTE_H,
  NOTE_TONE_KEY,
  NOTE_W,
  noteKeyAction,
  NOTE_MAX,
  NOTE_MIN,
  noteOffsetAt,
  noteOffsetFromWire,
  notePosition,
  noteSizeField,
  noteSizeOf,
  noteSizeWire,
  noteWire,
  notesInLasso,
  notesInRect,
  openNoteBoxes,
  resizeNote,
  resolveNotes,
  saveNoteTone,
  tabNoteSpot,
  toneField,
  type TargetLookup,
} from "./notes";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const throwing: Pick<Storage, "getItem" | "setItem"> = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

const card = { x: 100, y: 50, w: 300, h: 200 };
const frames: TargetLookup = (ref) => (ref.kind === "card" && ref.id === "hero" ? card : null);
const heroRef = { kind: "card", id: "hero" } as const;

describe("sticky note tone + keys", () => {
  it("keeps a note's identity across the local → server id swap", () => {
    const local = { id: "local-1" };
    const saved = { id: "m7", clientKey: "local-1" };
    expect(noteKey(local)).toBe("local-1");
    expect(noteKey(saved)).toBe("local-1");
    expect(findNote([{ id: "m1" }, saved], noteKey(local))).toBe(saved);
    expect(findNote([saved], "m7")).toBe(saved);
    expect(findNote([saved], "nope")).toBeUndefined();
  });

  it("remembers the default tone under desk.note.tone and falls back to paper", () => {
    const store = memoryStorage();
    expect(loadNoteTone(store)).toBe("default");
    saveNoteTone("rose", store);
    expect(store.data.get(NOTE_TONE_KEY)).toBe("rose");
    expect(loadNoteTone(store)).toBe("rose");
    store.data.set(NOTE_TONE_KEY, "neon");
    expect(loadNoteTone(store)).toBe("default");
    expect(loadNoteTone(null)).toBe("default");
    expect(loadNoteTone(throwing)).toBe("default");
    expect(() => saveNoteTone("sage", throwing)).not.toThrow();
  });

  it("stores no tone field for the default paper", () => {
    expect(toneField("default")).toEqual({});
    expect(toneField(undefined)).toEqual({});
    expect(toneField("mist")).toEqual({ tone: "mist" });
  });

  it("commits on Enter and Escape, spawns on Tab, and leaves Shift+Enter as a newline", () => {
    expect(noteKeyAction({ key: "Enter", shiftKey: false })).toBe("commit");
    expect(noteKeyAction({ key: "Escape", shiftKey: false })).toBe("commit");
    expect(noteKeyAction({ key: "Enter", shiftKey: true })).toBeNull();
    expect(noteKeyAction({ key: "Enter", shiftKey: false, isComposing: true })).toBeNull();
    expect(noteKeyAction({ key: "Tab", shiftKey: false })).toBe("tab");
    expect(noteKeyAction({ key: "Tab", shiftKey: true })).toBeNull();
    expect(noteKeyAction({ key: "a", shiftKey: false })).toBeNull();
  });
});

describe("notes", () => {
  it("positions card-anchored notes relative to their card and free notes in world space", () => {
    expect(notePosition({ cardId: "hero", note: { text: "", dx: 32, dy: 10 } }, frames)).toEqual({ x: 432, y: 60 });
    expect(notePosition({ cardId: null, note: { text: "", dx: -40, dy: 900 } }, frames)).toEqual({ x: -40, y: 900 });
    // A note whose card is gone reads its offset as a world position instead of vanishing.
    expect(notePosition({ cardId: "gone", note: { text: "", dx: 5, dy: 6 } }, frames)).toEqual({ x: 5, y: 6 });
    expect(notePosition({ cardId: "hero" }, frames)).toBeNull();
  });

  it("computes offsets for a drop point", () => {
    expect(noteOffsetAt(card, { x: 450, y: 80 })).toEqual({ dx: 50, dy: 30 });
    expect(noteOffsetAt(null, { x: 450, y: 80 })).toEqual({ dx: 450, dy: 80 });
  });

  it("round-trips notes through the wire anchor + target", () => {
    const anchored = { cardId: "hero", note: { text: "x", dx: 24, dy: -8 } };
    const wire = noteWire(anchored, card);
    expect(wire).toEqual({ anchor: { x: 424, y: 42 }, target: { cardId: "hero", x: 100, y: 50, w: 300, h: 200 } });
    expect(noteOffsetFromWire(heroRef, wire.anchor, wire.target)).toEqual({ dx: 24, dy: -8 });

    const free = { cardId: null, note: { text: "x", dx: 12, dy: 34 } };
    const freeWire = noteWire(free, null);
    expect(freeWire).toEqual({ anchor: { x: 12, y: 34 }, target: { cardId: null, x: 12, y: 34, w: 0, h: 0 } });
    expect(noteOffsetFromWire(null, freeWire.anchor, freeWire.target)).toEqual({ dx: 12, dy: 34 });
  });

  it("keeps legacy MarkDraft notes (empty target box) just right of the card", () => {
    expect(noteOffsetFromWire(heroRef, { x: 0, y: 0 }, { x: 0, y: 0, w: 0, h: 0 })).toEqual({ dx: 32, dy: 0 });
  });

  it("draws a soft cubic leader into the note's nearest edge (right, left, top, bottom)", () => {
    expect(leaderPath(card, { dx: 40, dy: 20 })).toBe("M 400 70 C 420 70, 420 84, 440 84");
    // Left of target: connects target's left edge (x=100) to the note's right header edge (to.x + w = 40).
    expect(leaderPath(card, { dx: -568, dy: 20 })).toBe("M 100 84 C 70 84, 70 84, 40 84");
    // Left of a zero-size arrow tip (x=109, y=542) with custom note width 200: right edge at x=85.
    const tip = { x: 109, y: 542, w: 0, h: 0 };
    expect(leaderPath(tip, { dx: -224, dy: -14, w: 200, h: 80 })).toBe("M 109 542 C 97 542, 97 542, 85 542");
    // Directly below arrow tip (note spans x=-65..135, tip x=109): connects vertically to note's top edge.
    expect(leaderPath(tip, { dx: -174, dy: 62, w: 200, h: 80 })).toBe("M 109 542 C 109 573, 109 573, 109 604");
    // Directly above arrow tip: connects vertically to note's bottom edge.
    expect(leaderPath(tip, { dx: -100, dy: -120, w: 200, h: 80 })).toBe("M 109 542 C 109 522, 109 522, 109 502");
  });

  it("places notes dropped onto arrows past the arrowhead in the arrow's direction", () => {
    const arrow = (x1: number, y1: number, x2: number, y2: number) => ({ id: "a", kind: "arrow" as const, seed: 1, x1, y1, x2, y2 });
    // Left-pointing arrow: note sits left of tip (109 - 208 - 24 = -123, 542 - 14 = 528)
    expect(arrowNoteSpot(arrow(384, 461, 109, 542), [])).toEqual({ x: 109 - NOTE_W - 24, y: 528 });
    // Right-pointing arrow: note sits right of tip
    expect(arrowNoteSpot(arrow(914, 459, 1196, 542), [])).toEqual({ x: 1220, y: 528 });
    // Upward arrow: note sits centered above tip
    expect(arrowNoteSpot(arrow(500, 300, 500, 100), [])).toEqual({ x: 500 - NOTE_W / 2, y: 100 - NOTE_H - 24 });
    // Downward arrow: note sits centered below tip
    expect(arrowNoteSpot(arrow(500, 100, 500, 300), [])).toEqual({ x: 500 - NOTE_W / 2, y: 324 });
  });

  it("spawns the Tab note one width plus a 16px gap to the right", () => {
    expect(NOTE_GAP).toBe(16);
    expect(nextNotePosition({ x: 10, y: 20 })).toEqual({ x: 10 + NOTE_W + 16, y: 20 });
  });

  it("recognizes the five sticky tones", () => {
    expect(["default", "butter", "rose", "mist", "sage"].every(isTone)).toBe(true);
    expect(isTone("neon")).toBe(false);
  });

  it("nudges a new note straight down until it covers no card or note", () => {
    const at = { x: 500, y: 100 };
    expect(clearNoteSpot(at, [])).toEqual(at);
    expect(clearNoteSpot(at, [{ x: 0, y: 0, w: 100, h: 100 }])).toEqual(at);
    const neighbour = { x: 480, y: 0, w: 300, h: 250 };
    const step = NOTE_H + NOTE_GAP;
    expect(clearNoteSpot(at, [neighbour])).toEqual({ x: 500, y: 100 + 2 * step });
    expect(clearNoteSpot(at, [neighbour, { x: 500, y: 100 + 2 * step, w: NOTE_W, h: NOTE_H }])).toEqual({ x: 500, y: 100 + 3 * step });
    expect(clearNoteSpot(at, [{ x: 0, y: -1e6, w: 1e4, h: 2e6 }])).toEqual(at);
  });

  it("drops a Tab-spawned note to the right when free, else below the current note", () => {
    const at = { x: 10, y: 20 };
    expect(tabNoteSpot(at, NOTE_H, [])).toEqual(nextNotePosition(at));
    const card = { x: 10 + NOTE_W + 8, y: 0, w: 400, h: 300 };
    expect(tabNoteSpot(at, NOTE_H, [card])).toEqual({ x: 10, y: 20 + NOTE_H + NOTE_GAP });
    expect(tabNoteSpot(at, 140, [card])).toEqual({ x: 10, y: 20 + 140 + NOTE_GAP });
  });
});

describe("sticky-note resize", () => {
  const start = { w: NOTE_W, h: NOTE_H };

  it("drags the right edge for width, the bottom edge for height, and the corner for both", () => {
    expect(resizeNote(start, "e", { x: 132, y: 90 })).toEqual({ w: 340, h: NOTE_H });
    expect(resizeNote(start, "s", { x: 132, y: 108 })).toEqual({ w: NOTE_W, h: 180 });
    expect(resizeNote(start, "se", { x: 132, y: 108 })).toEqual({ w: 340, h: 180 });
  });

  it("clamps to 140..720 wide and 64..900 tall, rounded to whole world units", () => {
    expect(NOTE_MIN).toEqual({ w: 140, h: 64 });
    expect(NOTE_MAX).toEqual({ w: 720, h: 900 });
    expect(resizeNote(start, "se", { x: -500, y: -500 })).toEqual(NOTE_MIN);
    expect(resizeNote(start, "se", { x: 5000, y: 5000 })).toEqual(NOTE_MAX);
    expect(clampNoteSize({ w: 300.6, h: 99.4 })).toEqual({ w: 301, h: 99 });
  });

  it("world deltas already account for zoom: the same screen drag at 2× moves half as far", () => {
    const z = 2;
    expect(resizeNote(start, "e", { x: 264 / z, y: 0 })).toEqual({ w: 340, h: NOTE_H });
  });

  it("reports a note's footprint and its wire / local size fields", () => {
    expect(noteSizeOf(undefined)).toEqual(start);
    expect(noteSizeOf({ w: 340, h: 180 })).toEqual({ w: 340, h: 180 });
    expect(noteSizeField(null)).toEqual({});
    expect(noteSizeField({ w: 340, h: 180 })).toEqual({ w: 340, h: 180 });
    expect(noteSizeWire({})).toBeNull();
    expect(noteSizeWire({ w: 340 })).toBeNull();
    expect(noteSizeWire({ w: 340, h: 180 })).toEqual({ w: 340, h: 180 });
  });

  it("Tab spawns the next note past a widened note's real width", () => {
    const at = { x: 10, y: 20 };
    expect(nextNotePosition(at, 340)).toEqual({ x: 10 + 340 + NOTE_GAP, y: 20 });
    expect(tabNoteSpot(at, 180, [], 340)).toEqual({ x: 10 + 340 + NOTE_GAP, y: 20 });
    const blocker = { x: 10 + 340 + NOTE_GAP, y: 20, w: 100, h: 100 };
    expect(tabNoteSpot(at, 180, [blocker], 340)).toEqual({ x: 10, y: 20 + 180 + NOTE_GAP });
  });
});

describe("sticky notes in multi-selection", () => {
  const marks = [
    { id: "m1", label: "#1", cardId: null, status: "open", note: { text: "a", dx: 0, dy: 0 } },
    { id: "m2", clientKey: "local-2", label: "#2", cardId: "hero", status: "open", note: { text: "b", dx: 32, dy: 0, w: 300, h: 120 } },
    { id: "m3", label: "#3", cardId: null, status: "resolved", note: { text: "c", dx: 10, dy: 10 } },
    { id: "m4", label: "#4", cardId: "ghost", status: "open", note: { text: "d", dx: 0, dy: 0 } },
  ] as const;

  it("boxes every open note by its stable key", () => {
    expect(openNoteBoxes(marks, frames)).toEqual([
      { key: "m1", box: { x: 0, y: 0, w: NOTE_W, h: NOTE_H } },
      { key: "local-2", box: { ...notePosition(marks[1], frames)!, w: 300, h: 120 } },
      { key: "m4", box: { x: 0, y: 0, w: NOTE_W, h: NOTE_H } },
    ]);
  });

  it("hits notes a marquee touches and notes whose center a lasso encloses", () => {
    expect(notesInRect(marks, frames, { x: 100, y: 30, w: 10, h: 10 })).toEqual(["m1", "m4"]);
    expect(notesInRect(marks, frames, { x: -50, y: -50, w: 2000, h: 2000 })).toEqual(["m1", "local-2", "m4"]);
    const around = [{ x: -10, y: -10 }, { x: 250, y: -10 }, { x: 250, y: 100 }, { x: -10, y: 100 }];
    expect(notesInLasso(marks, frames, around)).toEqual(["m1", "m4"]);
    expect(notesInLasso(marks, frames, around.slice(0, 2))).toEqual([]);
  });

  it("resolves every selected open note in one board update", () => {
    const board = { marks };
    const next = resolveNotes(board, new Set(["m1", "local-2", "m3"]));
    expect(next.marks.map((m) => m.status)).toEqual(["resolved", "resolved", "resolved", "open"]);
    expect(next.marks[2]).toBe(marks[2]);
    expect(resolveNotes(board, new Set())).toBe(board);
    expect(resolveNotes(board, new Set(["m3", "nope"]))).toBe(board);
  });
});

describe("agentPasteBlock", () => {
  it("names the mark, its card, the picked element, and the note text", () => {
    const mark = {
      id: "m7",
      cardId: "hero",
      note: { text: "  tighten this headline\nand the subhead  ", dx: 0, dy: 0 },
      element: { selector: "main > h1.title", tag: "h1", textSnippet: "Retry flow", outerHtmlSnippet: "<h1>Retry flow</h1>" },
    };
    expect(agentPasteBlock(mark, "Hero card")).toBe(
      ["Draugh mark m7", "Card: Hero card (card id: hero)", "Element: main > h1.title — “Retry flow”", "Note:", "tighten this headline", "and the subhead"].join("\n"),
    );
  });

  it("falls back to the card id, omits a missing element, and keeps an element without text", () => {
    expect(agentPasteBlock({ id: "m1", cardId: "hero", note: { text: "x", dx: 0, dy: 0 } }, null)).toBe("Draugh mark m1\nCard: hero (card id: hero)\nNote:\nx");
    const bare = { selector: "svg > path", tag: "path", textSnippet: "", outerHtmlSnippet: "" };
    expect(agentPasteBlock({ id: "m2", cardId: "hero", element: bare }, "Hero")).toBe("Draugh mark m2\nCard: Hero (card id: hero)\nElement: svg > path\nNote:\n");
  });

  it("names a non-card target or a free-floating note", () => {
    expect(agentPasteBlock({ id: "m3", cardId: null, targetRef: { kind: "edge", id: "a->b" }, note: { text: "why?", dx: 0, dy: 0 } }, null)).toBe(
      "Draugh mark m3\nTarget: edge a->b\nNote:\nwhy?",
    );
    expect(agentPasteBlock({ id: "m4", cardId: null, note: { text: "loose", dx: 0, dy: 0 } }, null)).toBe("Draugh mark m4\nTarget: free-floating note\nNote:\nloose");
  });
});

describe("agent note badge", () => {
  it("shows the agent name from its instance, or a generic label", () => {
    expect(agentBadge("codex@vps-1")).toBe("codex");
    expect(agentBadge(undefined)).toBe("agent");
    expect(agentBadge("")).toBe("agent");
  });
});
