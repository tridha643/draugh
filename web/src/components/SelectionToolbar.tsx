import { FILL_STYLES, type Bounds } from "../../../src/domain/geo";
import { Icon } from "./icons";
import { ShapeOptions } from "./ShapeOptions";
import type { StructureAction } from "../engine/structure";
import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from "react";
import {
  type AlignMode,
  type DistributeAxis,
  type ReorderDirection,
} from "../engine/rigging";
import { isClosedShape, isLineShape, lineRouting, strokeStyleOf, type RigShape, type RigStylePatch } from "../engine/riggingGeometry";
import { placeToolbar } from "../engine/toolbarPlacement";
import type { ArrowStyle, Edge, FillStyle } from "../types";
import type { TextFontFamily } from "../../../src/domain/text-fonts";
import type { LineRouting, MarkTone } from "../../../src/domain/board-values";
import { NoteToneGroup } from "./NoteTones";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";

export interface InkColorOption {
  readonly label: string;
  readonly value: string;
}

export const INK_COLORS: readonly InkColorOption[] = [
  { label: "Crimson", value: "#f43f5e" },
  { label: "Cobalt", value: "#2f3cff" },
  { label: "Ink", value: "currentColor" },
  { label: "Soft", value: "#adb0d0" },
  { label: "Amber", value: "#f59e0b" },
];
export const STROKE_WIDTHS: readonly { readonly label: string; readonly value: number }[] = [
  { label: "Thin", value: 2 },
  { label: "Medium", value: 4 },
  { label: "Bold", value: 7 },
];
export const OPACITIES: readonly number[] = [1, 0.6, 0.3];
const TEXT_FONTS: readonly { readonly label: string; readonly value: TextFontFamily }[] = [
  { label: "Excalifont", value: "excalidraw" },
  { label: "Sans", value: "sans" },
  { label: "Mono", value: "mono" },
  { label: "Shantell Sans Informal", value: "tldraw" },
  { label: "IBM Plex Serif", value: "serif" },
];

const DEFAULT_COLOR = "currentColor";
const DEFAULT_WIDTH = 4;
/** Clearance for the rig's rotation stem + grabber above the box. */
const STEM_CLEARANCE_PX = 32;
/** Fixed chrome the toolbar slides around (minimap, palette switcher). */
const AVOID_SELECTOR = "[data-toolbar-avoid]";

export interface SelectionToolbarProps {
  /** The selection box in toolbar-container (screen) pixels. */
  readonly anchor: Bounds;
  /** Container size for flip/clamp; defaults to the window. */
  readonly viewport?: { readonly w: number; readonly h: number };
  readonly cardCount: number;
  /** Screen height of the selected cards' title row, which the toolbar stays above. */
  readonly chromePx?: number;
  /** True mid-gesture (drag, pan, zoom, resize, rotate, draw): the toolbar fades out and ignores the pointer. */
  readonly interacting?: boolean;
  /** Selected ink shapes; their shared style drives the pressed states. */
  readonly shapes: readonly RigShape[];
  readonly onStyle?: (patch: RigStylePatch) => void;
  readonly onAlign?: (mode: AlignMode) => void;
  readonly onDistribute?: (axis: DistributeAxis) => void;
  readonly onReorder?: (dir: ReorderDirection) => void;
  readonly onAsk?: () => void;
  readonly onDuplicate?: () => void;
  readonly onDelete?: () => void;
  /** Shown for a lone line or arrow: straight / curved / elbow routing. */
  readonly onRouting?: (routing: LineRouting) => void;
  /** Stroke style for connectors and closed shapes. */
  readonly onArrowStyle?: (style: ArrowStyle) => void;
  /** A selected card-to-card edge: the toolbar shows only its style, routing, color and delete. */
  readonly edge?: Pick<Edge, "style" | "routing" | "color">;
  readonly onEdgeLook?: (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => void;
  /** Selected sticky notes (or the one being edited): the toolbar shows only paper tone, Resolve and Delete. `tone` is absent when they differ. */
  readonly note?: { readonly tone: MarkTone | undefined };
  readonly onNoteTone?: (tone: MarkTone) => void;
  readonly onResolve?: () => void;
  readonly onStructure?: (action: StructureAction) => void;
  readonly locked?: boolean;
  readonly grouped?: boolean;
  readonly clip?: boolean;
  readonly frame?: boolean;
}

/** The shared value of a style field across shapes, or undefined when mixed. */
function shared<S extends RigShape, T>(shapes: readonly S[], read: (s: S) => T): T | undefined {
  const first = shapes[0];
  if (!first) return undefined;
  const v = read(first);
  for (let i = 1; i < shapes.length; i++) if (read(shapes[i]!) !== v) return undefined;
  return v;
}

const next = <T,>(list: readonly T[], current: T | undefined): T => list[(Math.max(-1, current === undefined ? -1 : list.indexOf(current)) + 1) % list.length]!;

// 20×20 glyphs drawn at 1.5px, matching icons.tsx.
const GLYPH = {
  alignLeft: "M4 3.5 v13 M7 6.5 h8 M7 13.5 h5",
  alignCenterX: "M10 3.5 v13 M5 6.5 h10 M7 13.5 h6",
  alignRight: "M16 3.5 v13 M5 6.5 h8 M8 13.5 h5",
  alignTop: "M3.5 4 h13 M6.5 7 v8 M13.5 7 v5",
  alignCenterY: "M3.5 10 h13 M6.5 5 v10 M13.5 7 v6",
  alignBottom: "M3.5 16 h13 M6.5 5 v8 M13.5 8 v5",
  distributeH: "M3.5 4 v12 M16.5 4 v12 M8.5 7 h3 v6 h-3 Z",
  distributeV: "M4 3.5 h12 M4 16.5 h12 M7 8.5 h6 v3 h-6 Z",
  backward: "M6 8 h8 v8 h-8 Z M9 8 V4 h8 v8 h-3",
  forward: "M9 4 h8 v8 h-8 Z M6 8 v8 h8",
  duplicate: "M7.5 7.5 h8 v8 h-8 Z M12.5 7.5 V4.5 h-8 v8 h3",
  delete: "M4.5 6 h11 M8 6 V4.5 h4 V6 M6 6 l0.8 9.5 h6.4 L14 6",
  resolve: "M4.5 10.5 L8.5 14.5 L15.5 6",
  fillNone: "M4.5 4.5 h11 v11 h-11 Z",
  fillHachure: "M4.5 4.5 h11 v11 h-11 Z M4.5 11 L11 4.5 M4.5 15.5 L15.5 4.5 M9 15.5 L15.5 9",
  fillCross: "M4.5 4.5 h11 v11 h-11 Z M4.5 11 L11 4.5 M4.5 15.5 L15.5 4.5 M9 15.5 L15.5 9 M9 4.5 L15.5 11 M4.5 4.5 L15.5 15.5 M4.5 9 L11 15.5",
  routeStraight: "M4.5 15.5 L15.5 4.5",
  routeCurved: "M4.5 15.5 Q5 5 15.5 4.5",
  routeElbow: "M4.5 15.5 H10 V4.5 H15.5",
  styleClean: "M4 14.5 C7 4.5, 12 15.5, 16 5.5",
  styleSketchy: "M4 13.8 C7.2 5, 11.6 15, 16 5.8 M4.6 15 C7.6 6.2, 12.4 16, 15.4 5",
} as const;

const ARROW_STYLES: readonly [ArrowStyle, string, string][] = [
  ["smooth", "Clean", GLYPH.styleClean],
  ["sketchy", "Sketchy", GLYPH.styleSketchy],
  ["dashed", "Dashed", "M3 10 h2.5 M8.75 10 h2.5 M14.5 10 H17"],
  ["dotted", "Dotted", "M3 10h.2 M6.5 10h.2 M10 10h.2 M13.5 10h.2 M17 10h.2"],
  ["flow", "Flow", "M2 10h2 M7 10h2 M12 10h6 M14 6l4 4-4 4"],
  ["none", "No outline", "M3 17L17 3"],
];

const ROUTINGS: readonly [LineRouting, string, string][] = [
  ["straight", "Straight", GLYPH.routeStraight],
  ["curved", "Curved", GLYPH.routeCurved],
  ["elbow", "Elbow", GLYPH.routeElbow],
];

const FILL_GLYPH: Record<FillStyle, string> = { none: GLYPH.fillNone, hachure: GLYPH.fillHachure, "cross-hatch": GLYPH.fillCross, solid: GLYPH.fillNone, semi: GLYPH.fillNone, pattern: GLYPH.fillCross, fill: GLYPH.fillNone, "lined-fill": GLYPH.fillHachure };

function Glyph({ d, solid = false }: { readonly d: string; readonly solid?: boolean }): ReactElement {
  return (
    <svg className="rig-tb__icon" width={20} height={20} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={d} fill={solid ? "currentColor" : "none"} fillOpacity={solid ? 0.85 : undefined} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface BtnProps {
  readonly label: string;
  /** Tooltip text when it should read shorter than the accessible label. */
  readonly tipText?: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly kbd?: string;
  readonly variant?: "dot" | "danger";
}

/** Toolbar button with the shared chrome tooltip: the first waits, gliding along the toolbar (or from the dock) is instant. */
function Btn({ label, tipText = label, pressed, onClick, children, kbd, variant }: BtnProps): ReactElement {
  const tip = useTooltipGroup();
  const id = `rig:${label}`;
  const show = (): void => tip.enter(id, tipText, kbd);
  return (
    <span className="rig-tb__slot">
      <button
        type="button"
        className={variant ? `rig-tb__btn rig-tb__btn--${variant}` : "rig-tb__btn"}
        aria-label={label}
        aria-pressed={pressed}
        onClick={() => {
          tip.dismiss();
          onClick();
        }}
        onPointerEnter={show}
        onPointerLeave={() => tip.leave(id)}
        onFocus={show}
        onBlur={() => tip.leave(id)}
      >
        {children}
      </button>
      <TooltipBubble id={id} />
    </span>
  );
}

function StyleGroup({ value, onPick, allowNone, allowFlow }: { readonly allowNone?: boolean; readonly allowFlow?: boolean; readonly value: ArrowStyle | undefined; readonly onPick: (s: ArrowStyle) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Stroke style">
      {ARROW_STYLES.filter(([style]) => (allowNone || style !== "none") && (allowFlow || style !== "flow")).map(([st, label, d]) => (
        <Btn key={st} label={label} pressed={value === st} onClick={() => onPick(st)}>
          <Glyph d={d} />
        </Btn>
      ))}
    </div>
  );
}

function RoutingGroup({ value, onPick }: { readonly value: LineRouting | undefined; readonly onPick: (r: LineRouting) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Line routing">
      {ROUTINGS.map(([r, label, d]) => (
        <Btn key={r} label={label} pressed={value === r} onClick={() => onPick(r)}>
          <Glyph d={d} />
        </Btn>
      ))}
    </div>
  );
}

function FontGroup({ value, onPick }: { readonly value: TextFontFamily | undefined; readonly onPick: (font: TextFontFamily) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Font family">
      {TEXT_FONTS.map((f) => (
        <Btn key={f.value} label={`${f.label} font`} pressed={value === f.value} onClick={() => onPick(f.value)}>
          <span className="rig-tb__font" data-font={f.value} aria-hidden="true">
            Aa
          </span>
        </Btn>
      ))}
    </div>
  );
}

function ColorGroup({ value, onPick }: { readonly value: string | undefined; readonly onPick: (color: string) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Stroke color">
      {INK_COLORS.map((c) => (
        <Btn key={c.label} variant="dot" label={`${c.label} stroke`} tipText={c.label} pressed={value === c.value} onClick={() => onPick(c.value)}>
          <span className="rig-tb__dot" style={{ "--dot": c.value === "currentColor" ? "var(--ink)" : c.value } as CSSProperties} />
        </Btn>
      ))}
    </div>
  );
}

function DeleteBtn({ onClick }: { readonly onClick: () => void }): ReactElement {
  return (
    <Btn variant="danger" label="Delete" kbd="⌫" onClick={onClick}>
      <Glyph d={GLYPH.delete} />
    </Btn>
  );
}

/** Card-to-card edge controls: style, routing, color (Ink clears the override), delete. */
function edgeGroups(edge: NonNullable<SelectionToolbarProps["edge"]>, onLook: NonNullable<SelectionToolbarProps["onEdgeLook"]>, onDelete: (() => void) | undefined): ReactNode[] {
  const groups: ReactNode[] = [
    <StyleGroup key="style" allowFlow value={edge.style ?? "smooth"} onPick={(style) => onLook({ style })} />,
    <RoutingGroup key="routing" value={edge.routing ?? "curved"} onPick={(routing) => onLook({ routing })} />,
    <ColorGroup key="color" value={edge.color ?? DEFAULT_COLOR} onPick={(c) => onLook({ color: c === DEFAULT_COLOR ? undefined : c })} />,
  ];
  if (onDelete) {
    groups.push(
      <div key="actions" className="rig-tb__group" role="group" aria-label="Arrange">
        <DeleteBtn onClick={onDelete} />
      </div>,
    );
  }
  return groups;
}

/** Sticky-note controls: paper tone, Resolve, Delete. */
function noteGroups(tone: MarkTone | undefined, onTone: (tone: MarkTone) => void, onResolve: (() => void) | undefined, onDelete: (() => void) | undefined): ReactNode[] {
  const groups: ReactNode[] = [<NoteToneGroup key="tone" value={tone} onPick={onTone} />];
  if (!onResolve && !onDelete) return groups;
  groups.push(
    <div key="actions" className="rig-tb__group" role="group" aria-label="Note">
      {onResolve && (
        <Btn label="Resolve" onClick={onResolve}>
          <Glyph d={GLYPH.resolve} />
        </Btn>
      )}
      {onDelete && <DeleteBtn onClick={onDelete} />}
    </div>,
  );
  return groups;
}

const CSS = `
.rig-tb-anchor { position: absolute; left: 0; top: 0; pointer-events: none; will-change: transform; transition: opacity 120ms var(--ease-out); }
.rig-tb-anchor[data-interacting] { opacity: 0; transition-duration: 0ms; }
.rig-tb-anchor[data-interacting] .rig-tb { pointer-events: none; }
.rig-tb {
  display: flex; align-items: center; padding: var(--overlay-pad, 4px);
  width: max-content; box-sizing: border-box; flex-wrap: wrap;
  border: 0; border-radius: var(--overlay-radius, 6px);
  background: var(--glass-strong, var(--surface)); color: var(--soft);
  backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter);
  box-shadow: var(--overlay-shadow);
  pointer-events: auto; user-select: none; -webkit-user-select: none;
  transform-origin: bottom center; opacity: 1; transform: scale(1);
  transition: opacity 150ms var(--ease-out), transform 150ms var(--ease-out);
}
.rig-tb[data-placement="below"] { transform-origin: top center; }
@starting-style { .rig-tb { opacity: 0; transform: scale(0.96); } }
/* Balance whole control groups across rows when the toolbar is wider than the viewport. */
.rig-tb__controls { text-align: center; text-wrap: balance; line-height: 0; margin: -1px -4px; }
.rig-tb__group { display: flex; align-items: center; gap: 2px; }
.rig-tb__controls > :is(.rig-tb__group, .note-tones) { display: inline-flex; vertical-align: middle; margin: 1px 4px; }
.rig-tb__slot { position: relative; display: inline-flex; }
.rig-tb__btn {
  position: relative; display: grid; place-items: center; min-width: 28px; height: 28px; padding: 0 4px;
  border: 0; border-radius: var(--overlay-inner-radius, 2px); background: transparent; color: inherit; cursor: pointer;
  transition: transform var(--dur-press, 120ms) var(--ease-out), background-color 120ms ease, color 120ms ease;
}
.rig-tb__controls .rig-tb__btn { min-width: 24px; padding: 0 2px; }
/* Split the gap between hit areas, including when groups wrap onto another row. */
.rig-tb__btn::after { content: ""; position: absolute; inset: -1px; }
.rig-tb__btn:active { transform: scale(var(--press-scale, 0.96)); transition-duration: var(--dur-press, 120ms); }
.rig-tb[data-placement="below"] .dock-tooltip { bottom: auto; top: calc(100% + 8px); transform-origin: top center; }
.rig-tb__btn[aria-pressed="true"] { background: color-mix(in srgb, var(--blue) 18%, transparent); color: var(--ink); }
.rig-tb__btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.rig-tb__btn--danger { color: var(--mark-human); }
.rig-tb__dot {
  width: 14px; height: 14px; border-radius: 50%; background: var(--dot);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 14%, transparent);
}
.rig-tb__btn[aria-pressed="true"] .rig-tb__dot { box-shadow: 0 0 0 1.5px var(--surface), 0 0 0 2.5px var(--ink); }
.rig-tb__btn--dot[aria-pressed="true"] { background: transparent; }
.rig-tb__mono { font: 400 11px/1 var(--mono); letter-spacing: 0.02em; font-variant-numeric: tabular-nums; min-width: 34px; text-align: center; }
.rig-tb__icon { display: block; }
.rig-tb__font { font: 400 14px/1 var(--font-excalidraw); min-width: 20px; text-align: center; }
.rig-tb__font[data-font="sans"] { font-family: var(--sans); font-size: 13px; }
.rig-tb__font[data-font="mono"] { font-family: var(--mono); font-size: 12px; }
.rig-tb .note-tones { padding: 0 4px; }
@media (hover: hover) and (pointer: fine) {
  .rig-tb__btn:hover { background: color-mix(in srgb, var(--ink) 7%, transparent); color: var(--ink); }
  .rig-tb__btn--danger:hover { background: color-mix(in srgb, var(--mark-human) 14%, transparent); color: var(--mark-human); }
}
@media (prefers-reduced-motion: reduce) {
  .rig-tb, .rig-tb__btn { transition-property: opacity, background-color, color; transition-duration: 120ms; transition-timing-function: ease; }
  .rig-tb-anchor { transition-duration: 0ms; }
  .rig-tb, .rig-tb__btn:active { transform: none; }
  @starting-style { .rig-tb { transform: none; } }
}
`;

const sameBounds = (x: Bounds, y: Bounds): boolean => x.x === y.x && x.y === y.y && x.w === y.w && x.h === y.h;

function sameBoundsList(a: readonly Bounds[], b: readonly Bounds[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameBounds(a[i]!, b[i]!)) return false;
  }
  return true;
}

/** Props the memo compares by identity; `anchor`, `viewport` and `note` compare by value. */
const IDENTITY_PROPS = [
  "cardCount",
  "chromePx",
  "interacting",
  "shapes",
  "onStyle",
  "onAlign",
  "onDistribute",
  "onReorder",
  "onAsk",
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

function selectionToolbarPropsEqual(a: SelectionToolbarProps, b: SelectionToolbarProps): boolean {
  if (a.interacting && b.interacting) return true;
  return (
    sameBounds(a.anchor, b.anchor) &&
    sameViewport(a.viewport, b.viewport) &&
    sameNote(a.note, b.note) &&
    IDENTITY_PROPS.every((key) => a[key] === b[key])
  );
}

/** What the selected ink has in common: it decides which style controls show and which read as pressed. */
function inkFactsOf(shapes: readonly RigShape[], cardCount: number) {
  const closed = shapes.filter(isClosedShape);
  const texts = shapes.filter((s) => s.kind === "text");
  const outlines = shapes.filter((s) => "x1" in s);
  const loneLine = cardCount === 0 && shapes.length === 1 && shapes[0] && isLineShape(shapes[0]) ? shapes[0] : undefined;
  return {
    count: shapes.length,
    color: shared(shapes, (s) => s.color ?? DEFAULT_COLOR),
    width: shared(shapes, (s) => s.strokeWidth ?? DEFAULT_WIDTH),
    opacity: shared(shapes, (s) => s.opacity ?? 1),
    closed,
    fill: shared(closed, (s) => s.fillStyle ?? (s.kind === "note" ? "solid" : "none")),
    texts,
    font: shared(texts, (s) => s.fontFamily ?? "excalidraw"),
    outlines,
    arrowStyle: shared(outlines, strokeStyleOf),
    loneLine,
    routing: loneLine ? lineRouting(loneLine) : undefined,
  };
}
type InkFacts = ReturnType<typeof inkFactsOf>;

const handlerWhen = <Handler,>(shown: boolean, handler: Handler | undefined): Handler | undefined => (shown ? handler : undefined);

/** The handler behind each ordinary control section, or undefined while that section is hidden. */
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
type SectionHandlers = ReturnType<typeof sectionHandlers>;

/** Sections that show the toolbar on their own; Routing and Distribute only ever join another section. */
const VISIBLE_SECTIONS = ["arrowStyle", "style", "align", "reorder", "duplicate", "delete"] as const satisfies readonly (keyof SectionHandlers)[];

type EdgeModeProps = SelectionToolbarProps & Required<Pick<SelectionToolbarProps, "edge" | "onEdgeLook">>;
type NoteModeProps = SelectionToolbarProps & Required<Pick<SelectionToolbarProps, "note" | "onNoteTone">>;
const isEdgeMode = (p: SelectionToolbarProps): p is EdgeModeProps => p.edge !== undefined && p.onEdgeLook !== undefined;
const isNoteMode = (p: SelectionToolbarProps): p is NoteModeProps => p.note !== undefined && p.onNoteTone !== undefined;

function toolbarMode(p: SelectionToolbarProps, on: SectionHandlers) {
  const edgeMode = isEdgeMode(p);
  const noteMode = isNoteMode(p);
  return {
    edgeMode,
    noteMode,
    /** Neither an edge, a note, nor locked: the ink, align and arrange controls apply. */
    plain: !edgeMode && !noteMode && !p.locked,
    visible: !!p.onAsk || !!p.onStructure || edgeMode || noteMode || VISIBLE_SECTIONS.some((key) => on[key] !== undefined),
  };
}

function toolbarModel(p: SelectionToolbarProps, optionsFor: string | undefined) {
  const ink = inkFactsOf(p.shapes, p.cardCount);
  const on = sectionHandlers(p, ink);
  const mode = toolbarMode(p, on);
  const selectionKey = p.shapes.map((s) => s.id).join(",");
  const optionsOpen = mode.plain && on.style !== undefined && optionsFor === selectionKey;
  // The toolbar re-measures when any of these flips: together they decide which buttons it holds.
  const layoutKey = [
    p.onAsk !== undefined,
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
type ToolbarModel = ReturnType<typeof toolbarModel>;

/** Container size for flip/clamp: the given viewport, else the window. */
function viewportSize(viewport: SelectionToolbarProps["viewport"]): { readonly w: number; readonly h: number } {
  return {
    w: viewport?.w ?? (typeof window === "undefined" ? 1e5 : window.innerWidth),
    h: viewport?.h ?? (typeof window === "undefined" ? 1e5 : window.innerHeight),
  };
}

/** Calls `measure` when the toolbar or the chrome it avoids resizes, or the app's top-level children change. */
function observeLayout(el: HTMLElement, measure: () => void): () => void {
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
  if (ro) {
    ro.observe(el);
    const nodes = document.querySelectorAll(AVOID_SELECTOR);
    for (let i = 0; i < nodes.length; i++) ro.observe(nodes[i]!);
  }
  const appEl = el.closest(".app");
  const mo = appEl && typeof MutationObserver === "function" ? new MutationObserver(measure) : null;
  if (mo && appEl) mo.observe(appEl, { childList: true });
  return () => {
    ro?.disconnect();
    mo?.disconnect();
  };
}

/** Measures the toolbar and the fixed chrome it slides around ([data-toolbar-avoid]) for `placeToolbar`. */
function useToolbarMeasure(
  ref: RefObject<HTMLDivElement | null>,
  visible: boolean,
  interacting: boolean,
  layoutKey: string,
  vw: number,
  vh: number,
): { readonly size: { readonly w: number; readonly h: number }; readonly avoid: readonly Bounds[] } {
  const [size, setSize] = useState({ w: 0, h: 40 });
  const [avoid, setAvoid] = useState<readonly Bounds[]>([]);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    // Measure against the anchor's container, not the translated anchor itself: rects relative to a box that
    // moves with the toolbar would shift on every placement and make the avoid pass oscillate.
    const host = el.parentElement?.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const nodes = document.querySelectorAll(AVOID_SELECTOR);
    const rects: Bounds[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const r = nodes[i]!.getBoundingClientRect();
      rects.push({ x: r.left - host.left, y: r.top - host.top, w: r.width, h: r.height });
    }
    setAvoid((prev) => (sameBoundsList(prev, rects) ? prev : rects));
  }, []);

  // Measure only when the toolbar's own button set, viewport, or visible state changes — never on every render
  // or while hidden mid-gesture (`interacting`). Observers catch minimap toggles and drawer mount/unmount.
  useLayoutEffect(() => {
    if (!visible || interacting) return;
    measure();
    const el = ref.current;
    if (!el) return;
    return observeLayout(el, measure);
  }, [visible, interacting, layoutKey, vw, vh, measure]);

  return { size, avoid };
}

/** Edge or sticky-note controls, which replace the ink controls; null for any other selection. */
function specialGroups(p: SelectionToolbarProps): ReactNode[] | null {
  if (isEdgeMode(p)) return edgeGroups(p.edge, p.onEdgeLook, p.onDelete);
  if (isNoteMode(p)) return noteGroups(p.note.tone, p.onNoteTone, p.onResolve, p.onDelete);
  return null;
}

/** More styles, fill (closed shapes only) and opacity. */
function extrasGroup(ink: InkFacts, onStyle: (patch: RigStylePatch) => void, optionsOpen: boolean, onToggleOptions: () => void): ReactNode {
  const { fill, opacity } = ink;
  const extras: ReactNode[] = [
    <Btn key="options" label="More styles" pressed={optionsOpen} onClick={onToggleOptions}>
      <Glyph d="M3 5H9 M13 5H17 M3 10H5 M9 10H17 M3 15H11 M15 15H17 M10.9 3v4 M7 8v4 M13 13v4" />
    </Btn>
  ];
  if (ink.closed.length > 0) {
    extras.push(
      <Btn key="fill" label={`Fill: ${fill ?? "mixed"}`} onClick={() => onStyle({ fillStyle: next(FILL_STYLES, fill) })}>
        <Glyph d={FILL_GLYPH[fill ?? "none"]} solid={fill === "solid" || fill === "fill" || fill === "semi"} />
      </Btn>,
    );
  }
  extras.push(
    <Btn key="opacity" label={`Opacity ${opacity === undefined ? "mixed" : `${Math.round(opacity * 100)}%`}`} onClick={() => onStyle({ opacity: next(OPACITIES, opacity) })}>
      <span className="rig-tb__mono">{opacity === undefined ? "–" : `${Math.round(opacity * 100)}%`}</span>
    </Btn>,
  );
  return (
    <div key="extras" className="rig-tb__group">
      {extras}
    </div>
  );
}

/** Font (text only), color, width, then the extras. */
function styleGroups(ink: InkFacts, onStyle: (patch: RigStylePatch) => void, optionsOpen: boolean, onToggleOptions: () => void): ReactNode[] {
  const groups: ReactNode[] = [];
  if (ink.texts.length > 0) groups.push(<FontGroup key="font" value={ink.font} onPick={(fontFamily) => onStyle({ fontFamily })} />);
  groups.push(
    <ColorGroup key="color" value={ink.color} onPick={(c) => onStyle({ color: c })} />,
    <div key="width" className="rig-tb__group" role="group" aria-label="Stroke width">
      {STROKE_WIDTHS.map((sw, i) => (
        <Btn key={sw.label} label={`${sw.label} stroke`} pressed={ink.width === sw.value} onClick={() => onStyle({ strokeWidth: sw.value })}>
          <svg className="rig-tb__icon" width={20} height={20} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M4.5 10 h11" stroke="currentColor" strokeWidth={1 + i * 1.25} strokeLinecap="round" />
          </svg>
        </Btn>
      ))}
    </div>,
    extrasGroup(ink, onStyle, optionsOpen, onToggleOptions),
  );
  return groups;
}

const ALIGN_BUTTONS: readonly [AlignMode, string, string][] = [
  ["left", "Align left", GLYPH.alignLeft],
  ["centerX", "Align center horizontally", GLYPH.alignCenterX],
  ["right", "Align right", GLYPH.alignRight],
  ["top", "Align top", GLYPH.alignTop],
  ["centerY", "Align center vertically", GLYPH.alignCenterY],
  ["bottom", "Align bottom", GLYPH.alignBottom],
];

function alignGroup(onAlign: (mode: AlignMode) => void, onDistribute: ((axis: DistributeAxis) => void) | undefined): ReactNode {
  return (
    <div key="align" className="rig-tb__group" role="group" aria-label="Align">
      {ALIGN_BUTTONS.map(([mode, label, d]) => (
        <Btn key={mode} label={label} onClick={() => onAlign(mode)}>
          <Glyph d={d} />
        </Btn>
      ))}
      {onDistribute && (
        <>
          <Btn label="Distribute horizontally" onClick={() => onDistribute("horizontal")}>
            <Glyph d={GLYPH.distributeH} />
          </Btn>
          <Btn label="Distribute vertically" onClick={() => onDistribute("vertical")}>
            <Glyph d={GLYPH.distributeV} />
          </Btn>
        </>
      )}
    </div>
  );
}

/** Arrow style, routing, the style groups and align: the controls of a plain, unlocked selection. */
function inkGroups({ ink, on, optionsOpen }: ToolbarModel, onToggleOptions: () => void): ReactNode[] {
  const groups: ReactNode[] = [];
  if (on.arrowStyle) groups.push(<StyleGroup key="arrow-style" allowFlow={ink.closed.length === 0} allowNone={ink.closed.length === ink.outlines.length} value={ink.arrowStyle} onPick={on.arrowStyle} />);
  if (on.routing) groups.push(<RoutingGroup key="routing" value={ink.routing} onPick={on.routing} />);
  if (on.style) groups.push(...styleGroups(ink, on.style, optionsOpen, onToggleOptions));
  if (on.align) groups.push(alignGroup(on.align, on.distribute));
  return groups;
}

const GROUP_TOGGLE = {
  group: { label: "Group", kbd: "⌘G", glyph: "M2 2h16v16H2z M5 5h4v4H5z M11 11h4v4h-4z" },
  ungroup: { label: "Ungroup", kbd: "⌘⇧G", glyph: "M3 3h6v6H3z M11 11h6v6h-6z" },
} as const;
const LOCK_GLYPH = { locked: "M4 9h12v8H4z M7 9V6a3 3 0 0 1 6 0", unlocked: "M4 9h12v8H4z M7 9V6a3 3 0 0 1 6 0v3" } as const;

function structureGroup({ locked, grouped, frame, clip }: SelectionToolbarProps, inkCount: number, onStructure: (action: StructureAction) => void): ReactNode {
  const groupAction = grouped ? "ungroup" : "group";
  const toggle = GROUP_TOGGLE[groupAction];
  return (
    <div key="structure" className="rig-tb__group" role="group" aria-label="Structure">
      {!locked && (inkCount > 1 || grouped) && (
        <Btn label={toggle.label} kbd={toggle.kbd} onClick={() => onStructure(groupAction)}>
          <Glyph d={toggle.glyph} />
        </Btn>
      )}
      {!locked && frame && (
        <Btn label="Clip frame contents" pressed={clip} onClick={() => onStructure("clip")}>
          <Glyph d="M2 5h13v13M5 2v13h13" />
        </Btn>
      )}
      <Btn label={locked ? "Unlock" : "Lock"} kbd="⌘⇧L" onClick={() => onStructure("lock")}>
        <Glyph d={LOCK_GLYPH[locked ? "locked" : "unlocked"]} />
      </Btn>
    </div>
  );
}

function arrangeGroup({ reorder, duplicate, delete: onDelete }: SectionHandlers): ReactNode {
  if (!reorder && !duplicate && !onDelete) return null;
  return (
    <div key="actions" className="rig-tb__group" role="group" aria-label="Arrange">
      {reorder && (
        <>
          <Btn label="Send backward" kbd="[" onClick={() => reorder("backward")}>
            <Glyph d={GLYPH.backward} />
          </Btn>
          <Btn label="Bring forward" kbd="]" onClick={() => reorder("forward")}>
            <Glyph d={GLYPH.forward} />
          </Btn>
        </>
      )}
      {duplicate && (
        <Btn label="Duplicate" kbd="⌘D" onClick={duplicate}>
          <Glyph d={GLYPH.duplicate} />
        </Btn>
      )}
      {onDelete && <DeleteBtn onClick={onDelete} />}
    </div>
  );
}

/** The control groups in toolbar order, one flat keyed list so groups keep their identity across modes. */
function controlGroups(p: SelectionToolbarProps, m: ToolbarModel, onToggleOptions: () => void): ReactNode[] {
  const groups: ReactNode[] = specialGroups(p) ?? [];
  if (p.onAsk) groups.push(
    <div key="ask" className="rig-tb__group">
      <Btn label="Ask about selection" onClick={p.onAsk}><Icon name="ask" size={20} /></Btn>
    </div>,
  );
  if (m.plain) groups.push(...inkGroups(m, onToggleOptions));
  if (p.onStructure) groups.push(structureGroup(p, m.ink.count, p.onStructure));
  const actions = m.plain ? arrangeGroup(m.on) : null;
  if (actions) groups.push(actions);
  return groups;
}

/** Floating contextual toolbar above the rigging box: ink style, align/distribute, layer order, duplicate (ink only), delete. */
export const SelectionToolbar = memo(function SelectionToolbar(props: SelectionToolbarProps): ReactElement | null {
  const { anchor, viewport, chromePx = 0, interacting = false, shapes, onStyle } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [optionsFor,setOptionsFor] = useState<string>();
  const model = toolbarModel(props, optionsFor);
  const { w: vw, h: vh } = viewportSize(viewport);
  const { size, avoid } = useToolbarMeasure(ref, model.visible, interacting, model.layoutKey, vw, vh);

  if (!model.visible) return null;
  const clearance = Math.max(shapes.length > 0 ? STEM_CLEARANCE_PX : 0, chromePx);
  const { x, y, below } = placeToolbar({ anchor, size, viewport: { w: vw, h: vh }, clearance, avoid });
  const toggleOptions = () => setOptionsFor(model.optionsOpen ? undefined : model.selectionKey);

  return (
    <>
      <style href="desk-selection-toolbar" precedence="default">
        {CSS}
      </style>
      <div
        className="rig-tb-anchor"
        data-interacting={interacting || undefined}
        aria-hidden={interacting || undefined}
        inert={interacting}
        style={{ transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)` }}
      >
        <div
          ref={ref}
          className="rig-tb"
          style={{ maxWidth: Math.max(0, vw - 16) }}
          role="toolbar"
          aria-label="Selection"
          data-placement={below ? "below" : "above"}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="rig-tb__controls">{controlGroups(props, model, toggleOptions)}</div>
          {model.optionsOpen && onStyle && <ShapeOptions shapes={shapes} onPick={onStyle}/>}
        </div>
      </div>
    </>
  );
}, selectionToolbarPropsEqual);
