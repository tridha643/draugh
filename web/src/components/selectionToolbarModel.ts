import type { Bounds } from "../../../src/domain/geo";
import type { StructureAction } from "../engine/structure";
import type { AlignMode, DistributeAxis } from "../engine/alignSelection";
import type { ReorderDirection } from "../engine/reorderInkShapes";
import { isClosedShape, isLineShape, type RigShape } from "../engine/rigShapes";
import { lineRouting } from "../engine/lineRouting";
import { strokeStyleOf, type RigStylePatch } from "../engine/inkStyle";
import type { ArrowStyle, Edge } from "../types";
import type { LineRouting, MarkTone } from "../../../src/domain/board-values";

export const DEFAULT_INK_COLOR = "currentColor";
const DEFAULT_INK_WIDTH = 4;

export interface SelectionToolbarProps {
  readonly anchor: Bounds;
  readonly viewport?: { readonly w: number; readonly h: number };
  readonly cardCount: number;
  readonly chromePx?: number;
  readonly interacting?: boolean;
  readonly shapes: readonly RigShape[];
  readonly onStyle?: (patch: RigStylePatch) => void;
  readonly onAlign?: (mode: AlignMode) => void;
  readonly onDistribute?: (axis: DistributeAxis) => void;
  readonly onReorder?: (dir: ReorderDirection) => void;
  readonly onOpen?: () => void;
  readonly onAsk?: () => void;
  readonly onExportPdf?: () => void;
  readonly onDuplicate?: () => void;
  readonly onDelete?: () => void;
  readonly onRouting?: (routing: LineRouting) => void;
  readonly onArrowStyle?: (style: ArrowStyle) => void;
  readonly edge?: Pick<Edge, "style" | "routing" | "color">;
  readonly onEdgeLook?: (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => void;
  readonly note?: { readonly tone: MarkTone | undefined };
  readonly onNoteTone?: (tone: MarkTone) => void;
  readonly onResolve?: () => void;
  readonly onStructure?: (action: StructureAction) => void;
  readonly locked?: boolean;
  readonly grouped?: boolean;
  readonly clip?: boolean;
  readonly frame?: boolean;
}

function sharedInkValue<S extends RigShape, T>(shapes: readonly S[], read: (s: S) => T): T | undefined {
  const first = shapes[0];
  if (!first) return undefined;
  const v = read(first);
  for (let i = 1; i < shapes.length; i++) if (read(shapes[i]!) !== v) return undefined;
  return v;
}

export const sameBounds = (x: Bounds, y: Bounds): boolean => x.x === y.x && x.y === y.y && x.w === y.w && x.h === y.h;

const IDENTITY_PROPS = [
  "cardCount",
  "chromePx",
  "interacting",
  "shapes",
  "onStyle",
  "onAlign",
  "onDistribute",
  "onReorder",
  "onOpen",
  "onAsk",
  "onExportPdf",
  "onDuplicate",
  "onDelete",
  "onRouting",
  "onArrowStyle",
  "edge",
  "onEdgeLook",
  "onNoteTone",
  "onResolve",
  "onStructure",
  "locked",
  "grouped",
  "clip",
  "frame",
] as const satisfies readonly (keyof SelectionToolbarProps)[];

const sameViewport = (x: SelectionToolbarProps["viewport"], y: SelectionToolbarProps["viewport"]): boolean => x?.w === y?.w && x?.h === y?.h;
const sameNote = (x: SelectionToolbarProps["note"], y: SelectionToolbarProps["note"]): boolean =>
  x?.tone === y?.tone && (x === undefined) === (y === undefined);

export function selectionToolbarPropsEqual(a: SelectionToolbarProps, b: SelectionToolbarProps): boolean {
  if (a.interacting && b.interacting) return true;
  return (
    sameBounds(a.anchor, b.anchor) &&
    sameViewport(a.viewport, b.viewport) &&
    sameNote(a.note, b.note) &&
    IDENTITY_PROPS.every((key) => a[key] === b[key])
  );
}

function inkFactsOf(shapes: readonly RigShape[], cardCount: number) {
  const closed = shapes.filter(isClosedShape);
  const texts = shapes.filter((s) => s.kind === "text");
  const outlines = shapes.filter((s) => "x1" in s);
  const loneLine = cardCount === 0 && shapes.length === 1 && shapes[0] && isLineShape(shapes[0]) ? shapes[0] : undefined;
  return {
    count: shapes.length,
    color: sharedInkValue(shapes, (s) => s.color ?? DEFAULT_INK_COLOR),
    width: sharedInkValue(shapes, (s) => s.strokeWidth ?? DEFAULT_INK_WIDTH),
    opacity: sharedInkValue(shapes, (s) => s.opacity ?? 1),
    closed,
    fill: sharedInkValue(closed, (s) => s.fillStyle ?? (s.kind === "note" ? "solid" : "none")),
    texts,
    font: sharedInkValue(texts, (s) => s.fontFamily ?? "excalidraw"),
    outlines,
    arrowStyle: sharedInkValue(outlines, strokeStyleOf),
    loneLine,
    routing: loneLine ? lineRouting(loneLine) : undefined,
  };
}
export type InkFacts = ReturnType<typeof inkFactsOf>;

const handlerWhen = <Handler,>(shown: boolean, handler: Handler | undefined): Handler | undefined => (shown ? handler : undefined);

function sectionHandlers(p: SelectionToolbarProps, ink: InkFacts) {
  const itemCount = ink.count + p.cardCount;
  const hasInk = ink.count > 0;
  return {
    arrowStyle: handlerWhen(ink.outlines.length > 0, p.onArrowStyle),
    routing: handlerWhen(ink.loneLine !== undefined, p.onRouting),
    style: handlerWhen(hasInk, p.onStyle),
    align: handlerWhen(itemCount >= 2, p.onAlign),
    distribute: handlerWhen(itemCount >= 3, p.onDistribute),
    reorder: handlerWhen(hasInk, p.onReorder),
    duplicate: handlerWhen(hasInk, p.onDuplicate),
    delete: handlerWhen(itemCount > 0 || p.frame === true, p.onDelete),
  };
}
export type SectionHandlers = ReturnType<typeof sectionHandlers>;

const VISIBLE_SECTIONS = ["arrowStyle", "style", "align", "reorder", "duplicate", "delete"] as const satisfies readonly (keyof SectionHandlers)[];

type EdgeModeProps = SelectionToolbarProps & Required<Pick<SelectionToolbarProps, "edge" | "onEdgeLook">>;
type NoteModeProps = SelectionToolbarProps & Required<Pick<SelectionToolbarProps, "note" | "onNoteTone">>;
export const isEdgeMode = (p: SelectionToolbarProps): p is EdgeModeProps => p.edge !== undefined && p.onEdgeLook !== undefined;
export const isNoteMode = (p: SelectionToolbarProps): p is NoteModeProps => p.note !== undefined && p.onNoteTone !== undefined;

function toolbarMode(p: SelectionToolbarProps, on: SectionHandlers) {
  const edgeMode = isEdgeMode(p);
  const noteMode = isNoteMode(p);
  return {
    edgeMode,
    noteMode,
    plain: !edgeMode && !noteMode && !p.locked,
    visible: !!p.onExportPdf || !!p.onAsk || !!p.onStructure || edgeMode || noteMode || VISIBLE_SECTIONS.some((key) => on[key] !== undefined),
  };
}

export function toolbarModel(p: SelectionToolbarProps, optionsFor: string | undefined) {
  const ink = inkFactsOf(p.shapes, p.cardCount);
  const on = sectionHandlers(p, ink);
  const mode = toolbarMode(p, on);
  const selectionKey = p.shapes.map((s) => s.id).join(",");
  const optionsOpen = mode.plain && on.style !== undefined && optionsFor === selectionKey;
  const layoutKey = [
    p.onAsk !== undefined,
    p.onExportPdf !== undefined,
    optionsOpen,
    !!p.locked,
    p.onStructure !== undefined,
    !!p.grouped,
    mode.edgeMode,
    mode.noteMode,
    on.arrowStyle !== undefined,
    on.routing !== undefined,
    on.style !== undefined,
    ink.texts.length > 0,
    ink.closed.length > 0,
    on.align !== undefined,
    on.distribute !== undefined,
    on.reorder !== undefined,
    on.duplicate !== undefined,
    on.delete !== undefined,
    p.onResolve !== undefined,
  ].map(Number).join("");
  return { ink, on, ...mode, selectionKey, optionsOpen, layoutKey };
}
export type ToolbarModel = ReturnType<typeof toolbarModel>;
