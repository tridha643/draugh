import { describe, expect, it } from "vitest";
import { NO_SHAPES } from "../hooks/emptyCollections";
import { buildActiveToolbar } from "./activeToolbar";

type Input = Parameters<typeof buildActiveToolbar>[0];

const fn = (name: string) => Object.defineProperty(() => undefined, "name", { value: name });
const sel = {
  editingNote: null,
  selection: new Set<string>(),
  inkSelection: new Set<string>(),
  selectedNotes: new Set<string>(),
  selectedEdge: null,
  selectedFrame: null,
  onStructure: fn("onStructure"),
  onStyle: fn("onStyle"),
  onAlign: fn("onAlign"),
  onDistribute: fn("onDistribute"),
  onReorder: fn("onReorder"),
  duplicateSelection: fn("duplicateSelection"),
  deleteSelection: fn("deleteSelection"),
  onRouting: fn("onRouting"),
  onArrowStyle: fn("onArrowStyle"),
  onEdgeLook: fn("onEdgeLook"),
};
const notes = { onNoteTonePick: fn("onNoteTonePick"), onResolveSelectedNote: fn("onResolveSelectedNote") };
const board = {
  cards: [],
  marks: [
    { id: "m1", label: "", cardId: null, status: "open", note: { dx: 10, dy: 20, tone: "blue" } },
    { id: "m2", label: "", cardId: "c1", status: "open", clientKey: "k2", note: { dx: 0, dy: 0 } },
    { id: "m3", label: "", cardId: null, status: "resolved", note: { dx: 5, dy: 5 } },
  ],
  frames: [{ id: "f1", name: "F", x: 0, y: 40, w: 400, h: 300, clip: false }],
  edges: [{ id: "e1", from: "c1", to: "c2" }, { id: "e2", from: "c1", to: "gone" }],
};
const shape = { id: "i1", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 10, y2: 10, groupId: "g" };
const card = { id: "c1", frame: { x: 0, y: 0, w: 100, h: 100 } };

function toolbar(over: Record<string, unknown> = {}, selOver: Record<string, unknown> = {}) {
  const input = {
    onAsk: fn("onAsk"),
    onExportPdf: fn("onExportPdf"),
    board,
    camera: { x: 3, y: 4, z: 2 },
    viewport: { w: 800, h: 600 },
    tool: "select",
    rigging: false,
    interacting: false,
    rigActive: null,
    selectedCards: [],
    selectedShapes: [],
    selection: { ...sel, ...selOver },
    notes,
    frames: new Map([["c1", { x: 0, y: 0, w: 100, h: 100 }], ["c2", { x: 400, y: 300, w: 100, h: 100 }]]),
    targets: () => ({ x: 100, y: 100, w: 50, h: 50 }),
    ...over,
  } as unknown as Input;
  const el = buildActiveToolbar(input);
  if (!el) return null;
  const props = el.props as Record<string, unknown>;
  return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, typeof v === "function" ? v.name : v]));
}

describe("buildActiveToolbar", () => {
  it("anchors the rig toolbar to the selection and offers Structure only for ink", () => {
    expect(toolbar({ rigging: true, selectedShapes: [shape, { ...shape, id: "i2" }], rigActive: { kind: "move" } })).toEqual({
      anchor: { x: 3, y: 4, w: 20, h: 20 },
      viewport: { w: 800, h: 600 },
      interacting: true,
      cardCount: 0,
      onAsk: undefined,
      chromePx: 0,
      shapes: [shape, { ...shape, id: "i2" }],
      onStructure: "onStructure",
      locked: false,
      grouped: true,
      onStyle: "onStyle",
      onAlign: "onAlign",
      onDistribute: "onDistribute",
      onReorder: "onReorder",
      onDuplicate: "duplicateSelection",
      onDelete: "deleteSelection",
      onRouting: "onRouting",
      onArrowStyle: "onArrowStyle",
    });
    expect(toolbar({ rigging: true, selectedCards: [card], selectedShapes: [shape] })).toMatchObject({
      onAsk: "onAsk",
      onExportPdf: "onExportPdf",
      onStructure: undefined,
      chromePx: 68,
      cardCount: 1,
      interacting: false,
    });
    expect(toolbar({ rigging: true })).toBeNull();
  });

  it("puts an edited or lone selected note ahead of the rig, and hides its actions while another note is edited", () => {
    const lone = toolbar({ rigging: true, selectedShapes: [shape] }, { editingNote: "m1" });
    expect(lone).toMatchObject({ note: { tone: "blue" }, onResolve: undefined, onDelete: undefined, cardCount: 0, shapes: NO_SHAPES });
    expect(toolbar({}, { editingNote: "m1", selectedNotes: new Set(["m1"]) })).toMatchObject({ onResolve: "onResolveSelectedNote", onDelete: "deleteSelection" });
    expect(toolbar({}, { editingNote: "m1", selectedNotes: new Set(["k2"]) })).toMatchObject({ note: { tone: "blue" }, onResolve: undefined, onDelete: undefined });
    expect(toolbar({}, { selectedNotes: new Set(["k2"]) })).toMatchObject({ note: { tone: "default" }, onResolve: "onResolveSelectedNote" });
    expect(toolbar({ tool: "hand" }, { selectedNotes: new Set(["k2"]) })).toBeNull();
    expect(toolbar({}, { selectedNotes: new Set(["m3"]) })).toBeNull();
  });

  it("shows the shared tone for several notes, then edge and frame toolbars in that order", () => {
    expect(toolbar({}, { selectedNotes: new Set(["m1", "k2"]), selectedEdge: "e1" })).toMatchObject({ note: { tone: undefined }, onDelete: "deleteSelection" });
    expect(toolbar({}, { selectedNotes: new Set(["m3", "zz"]), selectedEdge: "e1", selectedFrame: "f1" })).toMatchObject({ edge: board.edges[0], onEdgeLook: "onEdgeLook" });
    expect(toolbar({}, { selectedEdge: "e2", selectedFrame: "f1" })).toEqual({
      anchor: { x: 3, y: 50, w: 800, h: 634 },
      viewport: { w: 800, h: 600 },
      interacting: false,
      cardCount: 0,
      shapes: NO_SHAPES,
      frame: true,
      onAsk: "onAsk",
      onStructure: "onStructure",
      locked: false,
      clip: false,
      onDelete: "deleteSelection",
    });
    expect(toolbar({ tool: "hand" }, { selectedEdge: "e1", selectedFrame: "f1" })).toBeNull();
  });
});
