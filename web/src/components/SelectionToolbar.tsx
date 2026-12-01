import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import {
  isClosedShape,
  isLineShape,
  lineRouting,
  type AlignMode,
  type DistributeAxis,
  type RigFillStyle,
  type RigLineRouting,
  type RigShape,
  type RigStyle,
  type ReorderDirection,
} from "../engine/rigging";
import { placeToolbar } from "../engine/toolbarPlacement";
import type { Bounds } from "../types";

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
export const FILL_STYLES: readonly RigFillStyle[] = ["none", "hachure", "cross-hatch", "solid"];
export const OPACITIES: readonly number[] = [1, 0.6, 0.3];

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
  /** True mid-gesture (drag, pan, zoom, resize, rotate, draw): the toolbar fades out and ignores the pointer. */
  readonly interacting?: boolean;
  /** Selected ink shapes; their shared style drives the pressed states. */
  readonly shapes: readonly RigShape[];
  readonly onStyle?: (patch: Partial<RigStyle>) => void;
  readonly onAlign?: (mode: AlignMode) => void;
  readonly onDistribute?: (axis: DistributeAxis) => void;
  readonly onReorder?: (dir: ReorderDirection) => void;
  readonly onDuplicate?: () => void;
  readonly onDelete?: () => void;
  /** Shown for a lone line or arrow: straight / curved / elbow routing. */
  readonly onRouting?: (routing: RigLineRouting) => void;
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
  fillNone: "M4.5 4.5 h11 v11 h-11 Z",
  fillHachure: "M4.5 4.5 h11 v11 h-11 Z M4.5 11 L11 4.5 M4.5 15.5 L15.5 4.5 M9 15.5 L15.5 9",
  fillCross: "M4.5 4.5 h11 v11 h-11 Z M4.5 11 L11 4.5 M4.5 15.5 L15.5 4.5 M9 15.5 L15.5 9 M9 4.5 L15.5 11 M4.5 4.5 L15.5 15.5 M4.5 9 L11 15.5",
  routeStraight: "M4.5 15.5 L15.5 4.5",
  routeCurved: "M4.5 15.5 Q5 5 15.5 4.5",
  routeElbow: "M4.5 15.5 H10 V4.5 H15.5",
} as const;

const ROUTINGS: readonly [RigLineRouting, string, string][] = [
  ["straight", "Straight", GLYPH.routeStraight],
  ["curved", "Curved", GLYPH.routeCurved],
  ["elbow", "Elbow", GLYPH.routeElbow],
];

const FILL_GLYPH: Record<RigFillStyle, string> = { none: GLYPH.fillNone, hachure: GLYPH.fillHachure, "cross-hatch": GLYPH.fillCross, solid: GLYPH.fillNone };

function Glyph({ d, solid = false }: { readonly d: string; readonly solid?: boolean }): ReactElement {
  return (
    <svg className="rig-tb__icon" width={20} height={20} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={d} fill={solid ? "currentColor" : "none"} fillOpacity={solid ? 0.85 : undefined} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Btn({ label, pressed, onClick, children, kbd }: { readonly label: string; readonly pressed?: boolean; readonly onClick: () => void; readonly children: ReactNode; readonly kbd?: string }): ReactElement {
  const title = kbd ? `${label}  ${kbd}` : label;
  return (
    <button type="button" className="rig-tb__btn" title={title} aria-label={label} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

const Rule = (): ReactElement => <span className="rig-tb__rule" aria-hidden="true" />;

const CSS = `
.rig-tb-anchor { position: absolute; left: 0; top: 0; pointer-events: none; will-change: transform; transition: opacity 140ms var(--ease-out); }
.rig-tb-anchor[data-interacting] { opacity: 0; transition-duration: 90ms; }
.rig-tb-anchor[data-interacting] .rig-tb { pointer-events: none; }
.rig-tb {
  display: flex; align-items: center; gap: 2px; padding: var(--overlay-pad, 4px);
  border: 0; border-radius: var(--overlay-radius, 6px);
  background: var(--glass, var(--surface)); color: var(--soft);
  backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter);
  box-shadow: var(--overlay-shadow);
  pointer-events: auto; user-select: none; -webkit-user-select: none;
  transform-origin: bottom center; opacity: 1; transform: scale(1);
  transition: opacity 150ms var(--ease-out), transform 150ms var(--ease-out);
}
.rig-tb[data-placement="below"] { transform-origin: top center; }
@starting-style { .rig-tb { opacity: 0; transform: scale(0.96); } }
.rig-tb__group { display: flex; align-items: center; gap: 2px; }
.rig-tb__rule { width: 1px; height: 16px; margin: 0 4px; background: var(--rule); flex: none; }
.rig-tb__btn {
  display: grid; place-items: center; min-width: 28px; height: 28px; padding: 0 4px;
  border: 0; border-radius: var(--overlay-inner-radius, 2px); background: transparent; color: inherit; cursor: pointer;
  transition: transform 140ms var(--ease-out), background-color 120ms ease, color 120ms ease;
}
.rig-tb__btn:active { transform: scale(0.96); transition-duration: 100ms; transition-timing-function: ease-out; }
.rig-tb__btn[aria-pressed="true"] { background: color-mix(in srgb, var(--blue) 18%, transparent); color: var(--ink); }
.rig-tb__btn:focus-visible { outline: 1px solid var(--blue-soft); outline-offset: 1px; }
.rig-tb__btn--danger { color: var(--mark-human); }
.rig-tb__dot {
  width: 14px; height: 14px; border-radius: 50%; background: var(--dot);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 14%, transparent);
}
.rig-tb__btn[aria-pressed="true"] .rig-tb__dot { box-shadow: 0 0 0 1.5px var(--surface), 0 0 0 2.5px var(--ink); }
.rig-tb__btn--dot[aria-pressed="true"] { background: transparent; }
.rig-tb__mono { font: 400 11px/1 var(--mono); letter-spacing: 0.02em; font-variant-numeric: tabular-nums; min-width: 28px; text-align: center; }
.rig-tb__icon { display: block; }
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

/** Floating contextual toolbar above the rigging box: ink style, align/distribute, layer order, duplicate, delete. */
export const SelectionToolbar = memo(function SelectionToolbar({
  anchor,
  viewport,
  cardCount,
  interacting = false,
  shapes,
  onStyle,
  onAlign,
  onDistribute,
  onReorder,
  onDuplicate,
  onDelete,
  onRouting,
}: SelectionToolbarProps): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 40 });
  const [avoid, setAvoid] = useState<readonly Bounds[]>([]);
  const inkCount = shapes.length;
  const itemCount = inkCount + cardCount;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    const host = el.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const rects = [...document.querySelectorAll(AVOID_SELECTOR)].map((n) => {
      const r = n.getBoundingClientRect();
      return { x: r.left - host.left, y: r.top - host.top, w: r.width, h: r.height };
    });
    setAvoid((prev) => (JSON.stringify(prev) === JSON.stringify(rects) ? prev : rects));
  });

  const color = shared(shapes, (s) => s.color ?? DEFAULT_COLOR);
  const width = shared(shapes, (s) => s.strokeWidth ?? DEFAULT_WIDTH);
  const opacity = shared(shapes, (s) => s.opacity ?? 1);
  const closed = shapes.filter(isClosedShape);
  const fill = shared(closed, (s) => s.fillStyle ?? (s.fill === true ? "hachure" : "none"));

  const loneLine = cardCount === 0 && inkCount === 1 && shapes[0] && isLineShape(shapes[0]) ? shapes[0] : undefined;
  const routing = loneLine ? lineRouting(loneLine) : undefined;
  const showRouting = loneLine !== undefined && onRouting !== undefined;
  const showStyle = inkCount > 0 && onStyle !== undefined;
  const showAlign = itemCount >= 2 && onAlign !== undefined;
  const showDistribute = itemCount >= 3 && onDistribute !== undefined;
  const showOrder = inkCount > 0 && onReorder !== undefined;
  const showDuplicate = onDuplicate !== undefined && itemCount > 0;
  const showDelete = onDelete !== undefined && itemCount > 0;
  if (!showStyle && !showAlign && !showOrder && !showDuplicate && !showDelete) return null;

  const vw = viewport?.w ?? (typeof window === "undefined" ? 1e5 : window.innerWidth);
  const vh = viewport?.h ?? (typeof window === "undefined" ? 1e5 : window.innerHeight);
  const clearance = inkCount > 0 ? STEM_CLEARANCE_PX : 0;
  const { x, y, below } = placeToolbar({ anchor, size, viewport: { w: vw, h: vh }, clearance, avoid });

  const groups: ReactNode[] = [];
  if (showRouting) {
    groups.push(
      <div key="routing" className="rig-tb__group" role="group" aria-label="Line routing">
        {ROUTINGS.map(([r, label, d]) => (
          <Btn key={r} label={label} pressed={routing === r} onClick={() => onRouting(r)}>
            <Glyph d={d} />
          </Btn>
        ))}
      </div>,
    );
  }
  if (showStyle) {
    groups.push(
      <div key="color" className="rig-tb__group" role="group" aria-label="Stroke color">
        {INK_COLORS.map((c) => (
          <button
            key={c.label}
            type="button"
            className="rig-tb__btn rig-tb__btn--dot"
            title={c.label}
            aria-label={`${c.label} stroke`}
            aria-pressed={color === c.value}
            onClick={() => onStyle({ color: c.value })}
          >
            <span className="rig-tb__dot" style={{ "--dot": c.value === "currentColor" ? "var(--ink)" : c.value } as CSSProperties} />
          </button>
        ))}
      </div>,
      <div key="width" className="rig-tb__group" role="group" aria-label="Stroke width">
        {STROKE_WIDTHS.map((sw, i) => (
          <Btn key={sw.label} label={`${sw.label} stroke`} pressed={width === sw.value} onClick={() => onStyle({ strokeWidth: sw.value })}>
            <svg className="rig-tb__icon" width={20} height={20} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <path d="M4.5 10 h11" stroke="currentColor" strokeWidth={1 + i * 1.25} strokeLinecap="round" />
            </svg>
          </Btn>
        ))}
      </div>,
    );
    const extras: ReactNode[] = [];
    if (closed.length > 0) {
      extras.push(
        <Btn key="fill" label={`Fill: ${fill ?? "mixed"}`} onClick={() => onStyle({ fillStyle: next(FILL_STYLES, fill) })}>
          <Glyph d={FILL_GLYPH[fill ?? "none"]} solid={fill === "solid"} />
        </Btn>,
      );
    }
    extras.push(
      <Btn key="opacity" label={`Opacity ${opacity === undefined ? "mixed" : `${Math.round(opacity * 100)}%`}`} onClick={() => onStyle({ opacity: next(OPACITIES, opacity) })}>
        <span className="rig-tb__mono">{opacity === undefined ? "–" : Math.round(opacity * 100)}</span>
      </Btn>,
    );
    groups.push(
      <div key="extras" className="rig-tb__group">
        {extras}
      </div>,
    );
  }
  if (showAlign) {
    const align: readonly [AlignMode, string, string][] = [
      ["left", "Align left", GLYPH.alignLeft],
      ["centerX", "Align center horizontally", GLYPH.alignCenterX],
      ["right", "Align right", GLYPH.alignRight],
      ["top", "Align top", GLYPH.alignTop],
      ["centerY", "Align center vertically", GLYPH.alignCenterY],
      ["bottom", "Align bottom", GLYPH.alignBottom],
    ];
    groups.push(
      <div key="align" className="rig-tb__group" role="group" aria-label="Align">
        {align.map(([mode, label, d]) => (
          <Btn key={mode} label={label} onClick={() => onAlign(mode)}>
            <Glyph d={d} />
          </Btn>
        ))}
        {showDistribute && (
          <>
            <Btn label="Distribute horizontally" onClick={() => onDistribute("horizontal")}>
              <Glyph d={GLYPH.distributeH} />
            </Btn>
            <Btn label="Distribute vertically" onClick={() => onDistribute("vertical")}>
              <Glyph d={GLYPH.distributeV} />
            </Btn>
          </>
        )}
      </div>,
    );
  }
  if (showOrder || showDuplicate || showDelete) {
    groups.push(
      <div key="actions" className="rig-tb__group" role="group" aria-label="Arrange">
        {showOrder && (
          <>
            <Btn label="Send backward" kbd="[" onClick={() => onReorder("backward")}>
              <Glyph d={GLYPH.backward} />
            </Btn>
            <Btn label="Bring forward" kbd="]" onClick={() => onReorder("forward")}>
              <Glyph d={GLYPH.forward} />
            </Btn>
          </>
        )}
        {showDuplicate && (
          <Btn label="Duplicate" kbd="⌘D" onClick={onDuplicate}>
            <Glyph d={GLYPH.duplicate} />
          </Btn>
        )}
        {showDelete && (
          <button type="button" className="rig-tb__btn rig-tb__btn--danger" title="Delete  ⌫" aria-label="Delete" onClick={onDelete}>
            <Glyph d={GLYPH.delete} />
          </button>
        )}
      </div>,
    );
  }

  return (
    <>
      <style href="desk-selection-toolbar" precedence="default">
        {CSS}
      </style>
      <div
        className="rig-tb-anchor"
        data-interacting={interacting || undefined}
        aria-hidden={interacting || undefined}
        style={{ transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)` }}
      >
        <div
          ref={ref}
          className="rig-tb"
          role="toolbar"
          aria-label="Selection"
          data-placement={below ? "below" : "above"}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {groups.flatMap((g, i) => (i === 0 ? [g] : [<Rule key={`rule-${i}`} />, g]))}
        </div>
      </div>
    </>
  );
});
