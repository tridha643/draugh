import { frameIndex } from "../engine/structure";
import { InkText, textLayout, paintText } from "./InkText";
import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import type { RoughGenerator } from "roughjs/bin/generator";
import { forwardRef, memo, useId, useImperativeHandle, useMemo, useRef, type ReactElement } from "react";
import { pathDashes, type PathDashes } from "../engine/dashes";
import { geoPaths } from "../engine/geo";
import { primitiveToInk } from "../engine/agentCanvas";
import { createInkPathCache, inkPathOrigin, localizeInkShape } from "../engine/inkPathCache";
import { leaderPath, noteTargetBounds, type TargetLookup } from "../engine/notes";
import { diamondPoints, fillStyleOf } from "../engine/interaction";
import { lineRouting, inkShapeBounds as rigShapeBounds, smoothLinePaths, strokeStyleOf } from "../engine/riggingGeometry";
import type { Outline, Bounds, Point } from "../../../src/domain/geo";
import type { AgentPrimitive, ArrowStyle, CanvasFrame, FillStyle, Frame, InkPoint, InkShape, Mark } from "../types";

const SVG_NS = "http://www.w3.org/2000/svg";
const INK = "currentColor";

/**
 * Committed ink sits in an SVG that spans the world and clips to it. Each shape carries its own `transform`, and
 * under `overflow: visible` Chrome re-layerizes all of them on every pan frame (about 50 ms for 2000 shapes).
 */
const WORLD_HALF_PX = 1_000_000;
const WORLD_SVG = {
  viewBox: `${-WORLD_HALF_PX} ${-WORLD_HALF_PX} ${2 * WORLD_HALF_PX} ${2 * WORLD_HALF_PX}`,
  style: { left: -WORLD_HALF_PX, top: -WORLD_HALF_PX, width: 2 * WORLD_HALF_PX, height: 2 * WORLD_HALF_PX, overflow: "hidden" },
} as const;

let generator: RoughGenerator | null = null;
/** rough.svg's generator, created lazily against a detached <svg> so paths render through React. */
function roughGen(): RoughGenerator {
  generator ??= rough.svg(document.createElementNS(SVG_NS, "svg")).generator;
  return generator;
}

/** perfect-freehand outline polygon → closed SVG path using quadratic midpoints. */
export function outlinePath(outline: readonly (readonly number[])[]): string {
  if (outline.length < 2) return "";
  const first = outline[0];
  if (!first) return "";
  const parts: string[] = new Array(outline.length + 2);
  parts[0] = `M ${(first[0] ?? 0).toFixed(2)} ${(first[1] ?? 0).toFixed(2)} Q`;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const ax = a?.[0] ?? 0;
    const ay = a?.[1] ?? 0;
    parts[i + 1] = `${ax.toFixed(2)} ${ay.toFixed(2)} ${((ax + (b?.[0] ?? 0)) * 0.5).toFixed(2)} ${((ay + (b?.[1] ?? 0)) * 0.5).toFixed(2)}`;
  }
  parts[outline.length + 1] = "Z";
  return parts.join(" ");
}

/** perfect-freehand outline → closed SVG path using quadratic midpoints. */
export function strokePath(points: readonly InkPoint[], size: number, highlighter = false): string {
  const len = points.length;
  if (len === 0) return "";
  if (highlighter) {
    return outlinePath(getStroke(points as unknown as number[][], {
      size,
      thinning: 0,
      simulatePressure: false,
      last: true,
    }));
  }
  let simulate = true;
  for (let i = 0; i < len; i++) {
    if (points[i]?.[2] !== 0.5) {
      simulate = false;
      break;
    }
  }
  const outline = getStroke(points as unknown as number[][], {
    size,
    thinning: 0.62,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure: simulate,
    start: { taper: size * 2, cap: true },
    end: { taper: size * 3, cap: true },
  });
  return outlinePath(outline);
}

/** `stroke` = outline, `sketch` = hachure / cross-hatch lines, `solid` = filled wash. */
interface RoughPath extends PathDashes {
  readonly d: string;
  readonly kind: "stroke" | "sketch" | "solid" | "semi" | "fill" | "detail";
}

const PATH_KINDS: Readonly<Record<string, RoughPath["kind"]>> = { fillSketch: "sketch", fillPath: "solid" };
const pathKind = (type: string): RoughPath["kind"] => PATH_KINDS[type] ?? "stroke";

/** SVG presentation per rough path kind: fill washes stay translucent so the work underneath still reads. */
export const ROUGH_STYLE: Record<RoughPath["kind"], { fill: string; stroke: string; width: string; opacity: string }> = {
  stroke: { fill: "none", stroke: INK, width: "1.6", opacity: "1" },
  detail: { fill: "none", stroke: "var(--ground, white)", width: "1.6", opacity: "1" },
  sketch: { fill: "none", stroke: INK, width: "0.7", opacity: "0.38" },
  solid: { fill: INK, stroke: "none", width: "0", opacity: "0.2" },
  semi: { fill: INK, stroke: "none", width: "0", opacity: "0.45" },
  fill: { fill: INK, stroke: "none", width: "0", opacity: "1" },
};

/**
 * Committed shapes' generated paths. Re-rendering 50 shapes after a refresh, undo or one new stroke regenerates
 * only shapes whose geometry changed; the live draft overlay calls `computeRoughPaths` directly and stays out.
 */
const PATH_CACHE_CAPACITY = 2048;
const roughCache = createInkPathCache<RoughPath[]>(PATH_CACHE_CAPACITY);
const strokeCache = createInkPathCache<string>(PATH_CACHE_CAPACITY);

/** Toolbar stroke weight → rough.js width: the default 4 keeps the original 1.6px hand-drawn line. */
const DEFAULT_STROKE_WIDTH = 4;
const ROUGH_WIDTH_PER_UNIT = 0.4;
export const roughStrokeWidth = (shape: InkShape): number => (shape.strokeWidth ?? DEFAULT_STROKE_WIDTH) * ROUGH_WIDTH_PER_UNIT;

// Rough scans every row after rotation, even with a large hatch gap. At extreme
// coordinates adding one to the scanline can also stop advancing altogether.
const MAX_ROUGH_DIAGONAL = 4096;

type RoughShape = Extract<InkShape, { x1: number }>;
type RoughOptions = Parameters<RoughGenerator["path"]>[1];

const HATCH_FILLS: ReadonlySet<FillStyle> = new Set(["hachure", "cross-hatch", "pattern", "lined-fill"]);
const PRIMITIVE_FILLS: ReadonlySet<FillStyle> = new Set(["none", "hachure", "cross-hatch", "solid"]);
/** Fill styles painted as one wash under the outline. */
const WASH_KINDS: Partial<Record<FillStyle, RoughPath["kind"]>> = { solid: "solid", semi: "semi", fill: "fill", "lined-fill": "solid" };

/** How one shape's outlines are inked: rough.js jitter when sketchy, otherwise a plain (maybe dashed) stroke. */
interface RoughPen {
  readonly oversized: boolean;
  readonly stroke: ArrowStyle;
  readonly strokeWidth: number;
  readonly opts: RoughOptions & { readonly seed: number };
}

function isOversized({ kind, x1, y1, x2, y2 }: RoughShape): boolean {
  return kind !== "line" && kind !== "arrow" &&
    (Math.hypot(x2 - x1, y2 - y1) > MAX_ROUGH_DIAGONAL || Math.max(Math.abs(x1), Math.abs(y1)) > 2 ** 50);
}

function paintOutline(paths: RoughPath[], pen: RoughPen, d: string, direction: "forward" | "reverse" | "closed"): void {
  if (!pen.oversized && pen.stroke === "sketchy") {
    const g = roughGen();
    for (const set of g.path(d, pen.opts).sets) paths.push({ d: g.opsToPath(set, 2), kind: "stroke" });
  } else if (pen.stroke !== "none") {
    paths.push({ d, kind: "stroke", ...pathDashes(pen.stroke, d, pen.strokeWidth, direction) });
  }
}

function connectorPaths(shape: RoughShape, kind: "line" | "arrow", pen: RoughPen): RoughPath[] {
  if (pen.stroke === "none") return [];
  const paths: RoughPath[] = [];
  const { shaft, head, tail } = smoothLinePaths({ ...shape, kind });
  paintOutline(paths, pen, shaft, tail && !head ? "reverse" : "forward");
  for (const d of [tail, head]) {
    if (!d) continue;
    if (d.endsWith("Z")) paths.push({ d, kind: "fill" });
    else if (pen.stroke === "sketchy") paintOutline(paths, pen, d, "forward");
    else paths.push({ d, kind: "stroke" });
  }
  return paths;
}

/** rough.js fill options for a closed shape's fill style. */
function sketchOptions(opts: RoughPen["opts"], style: FillStyle) {
  return {
    ...opts,
    fill: style === "none" ? undefined : INK,
    fillStyle: style === "none" ? "hachure" : style,
    hachureGap: style === "cross-hatch" ? 9 : 7,
    hachureAngle: -41,
    fillWeight: 0.7,
  };
}

type BasicKind = "rect" | "diamond" | "ellipse";
const isBasicKind = (kind: Outline): kind is BasicKind => kind === "rect" || kind === "diamond" || kind === "ellipse";

/** The original rect / diamond / ellipse primitives, whose seeded jitter existing boards were drawn with. */
function roughPrimitivePaths(kind: BasicKind, b: Bounds, sketch: RoughOptions): RoughPath[] {
  const g = roughGen();
  const drawable = kind === "rect" ? g.rectangle(b.x, b.y, b.w, b.h, sketch)
    : kind === "diamond" ? g.polygon(diamondPoints(b).map((p): [number, number] => [p.x, p.y]), sketch)
    : g.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, sketch);
  return drawable.sets.map((set) => ({ d: g.opsToPath(set, 2), kind: pathKind(set.type) }));
}

/** Wash and hatch layers that sit under a closed outline. */
function fillPaths(style: FillStyle, outline: string, sketch: ReturnType<typeof sketchOptions>): RoughPath[] {
  const paths: RoughPath[] = [];
  const wash = WASH_KINDS[style];
  if (wash) paths.push({ d: outline, kind: wash });
  if (HATCH_FILLS.has(style)) {
    const g = roughGen();
    const hatch = style === "pattern" || style === "lined-fill"
      ? { ...sketch, fillStyle: style === "pattern" ? "cross-hatch" : "hachure", roughness: 0, disableMultiStrokeFill: true, fillWeight: 1.2 }
      : sketch;
    for (const set of g.path(outline, { ...hatch, stroke: "none" }).sets) {
      paths.push({ d: g.opsToPath(set, 2), kind: "sketch" });
    }
  }
  return paths;
}

function closedShapePaths(shape: RoughShape, kind: Outline, pen: RoughPen): RoughPath[] {
  const { x1, y1, x2, y2 } = shape;
  const fill = fillStyleOf(shape);
  const style = pen.oversized && HATCH_FILLS.has(fill) ? "solid" : fill;
  const b = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  const sketch = sketchOptions(pen.opts, style);
  // Preserve the original roughjs primitives (and their seeded jitter) for existing boards.
  if (isBasicKind(kind) && !pen.oversized && pen.stroke === "sketchy" && PRIMITIVE_FILLS.has(style)) return roughPrimitivePaths(kind, b, sketch);

  const { outline, detail } = geoPaths(kind, b);
  const paths = fillPaths(style, outline, sketch);
  paintOutline(paths, pen, outline, "closed");
  if (detail) paths.push({ d: detail, kind: style === "fill" ? "detail" : "stroke" });
  return paths;
}

function computeRoughPaths(shape: RoughShape, strokeWidth = roughStrokeWidth(shape)): RoughPath[] {
  const { kind } = shape;
  const pen: RoughPen = {
    oversized: isOversized(shape),
    stroke: strokeStyleOf(shape),
    strokeWidth,
    opts: { seed: shape.seed, stroke: INK, strokeWidth, roughness: 1.1, bowing: 1.2 },
  };
  if (kind === "line" || kind === "arrow") return connectorPaths(shape, kind, pen);
  return closedShapePaths(shape, kind, pen);
}

function translateTransform(origin: Point): string | undefined {
  return origin.x === 0 && origin.y === 0 ? undefined : `translate(${origin.x} ${origin.y})`;
}

function roughPaths(shape: Extract<InkShape, { x1: number }>): RoughPath[] {
  return roughCache.get(shape, () => computeRoughPaths(localizeInkShape(shape)));
}

const HIGHLIGHT_OPACITY = 0.38;

function freehandPath(shape: Extract<InkShape, { kind: "stroke" }>): string {
  const size = (shape.size * (shape.strokeWidth ?? DEFAULT_STROKE_WIDTH)) / DEFAULT_STROKE_WIDTH;
  return strokePath(shape.points, size, shape.highlighter);
}

function paintFreehand(el: SVGPathElement, shape: Extract<InkShape, { kind: "stroke" }>): void {
  const d = freehandPath(shape);
  if (d) el.setAttribute("d", d);
  else el.removeAttribute("d");
  if (shape.highlighter) el.setAttribute("opacity", String(HIGHLIGHT_OPACITY));
  else el.removeAttribute("opacity");
}

function ShapeBody({ shape }: { readonly shape: InkShape }): ReactElement {
  if (shape.kind === "stroke") {
    const origin = inkPathOrigin(shape);
    return (
      <path
        d={strokeCache.get(shape, () => freehandPath(localizeInkShape(shape)))}
        transform={translateTransform(origin)}
        fill={INK}
        stroke="none"
        opacity={shape.highlighter ? HIGHLIGHT_OPACITY : undefined}
      />
    );
  }
  const label = textLayout(shape);
  if (shape.kind === "text") return <InkText layout={label!} />;
  const origin = inkPathOrigin(shape);
  return (
    <>
      <g transform={translateTransform(origin)}>
        {roughPaths(shape).map((p, i) => {
          const s = ROUGH_STYLE[p.kind];
          const width = p.kind === "stroke" || p.kind === "detail" ? roughStrokeWidth(shape) : s.width;
          return <path key={i} d={p.d} fill={s.fill} stroke={s.stroke} strokeWidth={width} strokeDasharray={p.dash} strokeDashoffset={p.dashOffset} strokeLinecap="round" strokeLinejoin="round" opacity={s.opacity} />;
        })}
      </g>
      {label && <InkText layout={label} />}
    </>
  );
}

/** SVG `rotate(deg cx cy)` around the shape's own bounds center, or undefined when unrotated. */
export function inkRotateTransform(shape: InkShape): string | undefined {
  const rad = shape.rotation ?? 0;
  if (rad === 0) return undefined;
  const b = rigShapeBounds(shape);
  return `rotate(${(rad * 180) / Math.PI} ${b.x + b.w / 2} ${b.y + b.h / 2})`;
}

/**
 * One committed ink shape. The outer group carries identity, color and opacity and stays free for
 * drag-time `style.transform`; rotation lives on an inner group so the two never fight.
 */
export const InkShapeView = memo(function InkShapeView({ shape }: { readonly shape: InkShape }): ReactElement | null {
  const color = shape.color && shape.color !== "currentColor" ? shape.color : undefined;
  return (
    <g
      data-ink-id={shape.id}
      data-ink-kind={shape.kind}
      data-fill-style={shape.kind === "stroke" || shape.kind === "text" ? undefined : fillStyleOf(shape)}
      data-routing={shape.kind === "line" || shape.kind === "arrow" ? lineRouting(shape) : undefined}
      data-stroke-style={"x1" in shape ? strokeStyleOf(shape) : undefined}
      style={color ? { color } : undefined}
      opacity={shape.opacity === undefined || shape.opacity === 1 ? undefined : shape.opacity}
    >
      <g transform={inkRotateTransform(shape)}>
        <ShapeBody shape={shape} />
      </g>
    </g>
  );
});

interface InkLayerProps {
  readonly frames?: readonly CanvasFrame[];
  readonly ink: readonly InkShape[];
  readonly marks: readonly Mark[];
  /** Bounds of every object a note can pin to; each anchored note draws a dashed leader to its object. */
  readonly targets: TargetLookup;
  /** Card frames used to clip section-anchored shapes cleanly to their host card's viewport. */
  readonly cardFrames?: ReadonlyMap<string, Frame>;
  /** Shape ids that should be clipped to their host card's frame (excludes cross-boundary callout arrows). */
  readonly clippedIds?: ReadonlySet<string>;
}

/** Stable SVG `<clipPath>` id for one card's anchored ink group. */
const cardClipId = (cardId: string): string => `ink-clip-${cardId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

/**
 * Memoized committed human red-pen layer. Lives inside the world transform and stacks above every live card.
 * Completely isolated from the live active stroke overlay so drawing never re-renders or re-diffs existing shapes.
 */
export const InkLayer = memo(function InkLayer({ ink, marks, targets, cardFrames, clippedIds, frames }: InkLayerProps): ReactElement {
  const prefix = useId();
  const masks = useMemo(() => {
    const masks = new Map<string, { id: string; box: Bounds }>();
    if (frames?.length) {
      const index = frameIndex(frames);
      for (const shape of ink) {
        if (!shape.parentId || masks.has(shape.parentId)) continue;
        const box = index.get(shape.parentId)?.clip;
        if (box) masks.set(shape.parentId, { id: `${prefix}-frame-${masks.size}`, box });
      }
    }
    return masks;
  }, [frames, ink, prefix]);
  const renderShape = (shape: InkShape) => {
    const mask = shape.parentId && masks.get(shape.parentId);
    const view = <InkShapeView key={shape.id} shape={shape} />;
    return mask ? <g key={shape.id} clipPath={`url(#${mask.id})`}>{view}</g> : view;
  };

  const hidden = useMemo(() => {
    const set = new Set<string>();
    for (const m of marks) {
      if (m.status === "resolved") set.add(m.id);
    }
    return set;
  }, [marks]);

  const { free, byCard } = useMemo(() => {
    const freeList: InkShape[] = [];
    const grouped = new Map<string, InkShape[]>();
    for (const s of ink) {
      if (s.markId && hidden.has(s.markId)) continue;
      const shouldClip = clippedIds ? clippedIds.has(s.id) : Boolean(s.sectionAnchor);
      if (s.cardId && shouldClip && cardFrames?.has(s.cardId)) {
        const list = grouped.get(s.cardId);
        if (list) list.push(s);
        else grouped.set(s.cardId, [s]);
      } else {
        freeList.push(s);
      }
    }
    return { free: freeList, byCard: grouped };
  }, [ink, hidden, cardFrames, clippedIds]);

  return (
    <svg className="layer layer--ink" aria-hidden="true" {...WORLD_SVG}>
      {masks.size > 0 && (
        <defs>
          {[...masks].map(([frameId, { id, box }]) => (
            <clipPath key={frameId} id={id}>
              <rect data-frame-clip={frameId} x={box.x} y={box.y} width={box.w} height={box.h} />
            </clipPath>
          ))}
        </defs>
      )}
      {byCard.size > 0 && cardFrames && (
        <defs>
          {[...byCard.keys()].map((cardId) => {
            const f = cardFrames.get(cardId);
            if (!f) return null;
            return (
              <clipPath key={cardId} id={cardClipId(cardId)}>
                <rect x={f.x} y={f.y} width={f.w} height={f.h} rx={3} />
              </clipPath>
            );
          })}
        </defs>
      )}
      {marks.map((m) => {
        const box = m.note && m.status !== "resolved" ? noteTargetBounds(m, targets) : null;
        if (!box || !m.note) return null;
        return <path key={`lead-${m.clientKey ?? m.id}`} data-leader-mark={m.id} data-author-kind={m.authorKind} className="note-leader" d={leaderPath(box, m.note)} />;
      })}
      {[...byCard.entries()].map(([cardId, shapes]) => (
        <g key={`card-ink-${cardId}`} data-card-ink-group={cardId}>
          <g clipPath={`url(#${cardClipId(cardId)})`}>
            {shapes.map(renderShape)}
          </g>
        </g>
      ))}
      {free.map(renderShape)}
    </svg>
  );
});

/** Agent `canvas_draw` shapes, arrows, and labels: same hand-drawn rendering as the human's ink, in agent cobalt. */
export const AgentInkLayer = memo(function AgentInkLayer({ primitives }: { readonly primitives: readonly AgentPrimitive[] }): ReactElement {
  const shapes = useMemo(() => primitives.flatMap((p) => primitiveToInk(p) ?? []), [primitives]);
  return (
    <svg className="layer layer--ink layer--agent" aria-hidden="true" {...WORLD_SVG}>
      {shapes.map((s) => (
        <InkShapeView key={s.id} shape={s} />
      ))}
    </svg>
  );
});

export interface ActiveInkOverlayHandle {
  setDraft(shape: InkShape | null): void;
  /** Imperative preview for bound follower arrows & mid-rig shapes: updates SVG DOM directly with 0 React renders. */
  setPreviewShapes(shapes: readonly InkShape[] | null): void;
}

interface PreviewSlot {
  readonly outer: SVGGElement;
  readonly inner: SVGGElement;
  readonly pathGroup: SVGGElement;
  readonly paths: SVGPathElement[];
  text: SVGTextElement | null;
}

function setTransformAttr(el: SVGElement, transform: string | undefined): void {
  if (transform) el.setAttribute("transform", transform);
  else el.removeAttribute("transform");
}

function paintPath(el: SVGPathElement, spec: RoughPath, strokeWidth: number): void {
  const s = ROUGH_STYLE[spec.kind];
  el.style.display = "";
  el.setAttribute("d", spec.d);
  el.setAttribute("stroke-linecap", "round");
  el.setAttribute("stroke-linejoin", "round");
  el.setAttribute("fill", s.fill);
  el.setAttribute("stroke", s.stroke);
  el.setAttribute("stroke-width", spec.kind === "stroke" || spec.kind === "detail" ? String(strokeWidth) : s.width);
  el.setAttribute("opacity", s.opacity);
  if (spec.dash === undefined) el.removeAttribute("stroke-dasharray");
  else el.setAttribute("stroke-dasharray", String(spec.dash));
  if (spec.dashOffset === undefined) el.removeAttribute("stroke-dashoffset");
  else el.setAttribute("stroke-dashoffset", String(spec.dashOffset));
}

/** Hides pooled draft paths from `start` on, touching only the ones still shown. */
function hidePooledPaths(pool: readonly SVGPathElement[], start: number): void {
  for (let i = start; i < pool.length; i++) {
    const p = pool[i];
    if (p && p.style.display !== "none") p.style.display = "none";
  }
}

function clearDraftStroke(strokeEl: SVGPathElement): void {
  if (strokeEl.getAttribute("d")) strokeEl.removeAttribute("d");
  strokeEl.removeAttribute("transform");
}

/** Paints a rough draft into the pooled paths under `roughEl`, growing the pool when the shape needs more. */
function paintRoughDraft(roughEl: SVGGElement, pool: SVGPathElement[], shape: RoughShape): void {
  setTransformAttr(roughEl, translateTransform(inkPathOrigin(shape)));
  const paths = computeRoughPaths(localizeInkShape(shape));
  for (let i = 0; i < paths.length; i++) {
    const spec = paths[i];
    if (!spec) continue;
    let el = pool[i];
    if (!el) {
      el = document.createElementNS(SVG_NS, "path");
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", INK);
      roughEl.appendChild(el);
      pool.push(el);
    }
    paintPath(el, spec, roughStrokeWidth(shape));
  }
  hidePooledPaths(pool, paths.length);
}

function renderPreviewSlot(slot: PreviewSlot, shape: InkShape): void {
  const color = shape.color && shape.color !== "currentColor" ? shape.color : "";
  slot.outer.style.display = "";
  slot.outer.style.color = color;
  if (shape.opacity === undefined || shape.opacity === 1) slot.outer.removeAttribute("opacity");
  else slot.outer.setAttribute("opacity", String(shape.opacity));
  setTransformAttr(slot.inner, inkRotateTransform(shape));

  const layout = shape.kind === "stroke" ? null : textLayout(shape);
  if (layout) {
    let textEl = slot.text;
    if (!textEl) {
      textEl = document.createElementNS(SVG_NS, "text");
      textEl.setAttribute("class", "ink-text");
      textEl.setAttribute("fill", INK);
      slot.text = textEl;
    }
    textEl.style.display = "";
    if (slot.inner.lastChild !== textEl) slot.inner.appendChild(textEl);
    paintText(textEl, layout);
  } else if (slot.text) slot.text.style.display = "none";

  if (shape.kind === "text") {
    slot.pathGroup.removeAttribute("transform");
    for (const path of slot.paths) path.style.display = "none";
    return;
  }

  setTransformAttr(slot.pathGroup, translateTransform(inkPathOrigin(shape)));

  if (shape.kind === "stroke") {
    let el = slot.paths[0];
    if (!el) {
      el = document.createElementNS(SVG_NS, "path");
      slot.pathGroup.appendChild(el);
      slot.paths.push(el);
    }
    el.style.display = "";
    paintFreehand(el, localizeInkShape(shape));
    el.setAttribute("fill", INK);
    el.setAttribute("stroke", "none");
    el.removeAttribute("stroke-width");
    el.removeAttribute("stroke-dasharray");
    el.removeAttribute("stroke-dashoffset");
    for (let i = 1; i < slot.paths.length; i++) slot.paths[i]!.style.display = "none";
    return;
  }

  const paths = computeRoughPaths(localizeInkShape(shape));
  const strokeW = roughStrokeWidth(shape);
  for (let i = 0; i < paths.length; i++) {
    const spec = paths[i]!;
    let el = slot.paths[i];
    if (!el) {
      el = document.createElementNS(SVG_NS, "path");
      slot.pathGroup.appendChild(el);
      slot.paths.push(el);
    }
    paintPath(el, spec, strokeW);
  }
  for (let i = paths.length; i < slot.paths.length; i++) slot.paths[i]!.style.display = "none";
}

/**
 * Zero-React-re-render overlay for the active pen stroke, rough shape being drawn, or mid-drag bound arrows.
 * Mutates persistent pooled SVG elements directly via DOM refs on rAF.
 */
export const ActiveInkOverlay = memo(
  forwardRef<ActiveInkOverlayHandle>(function ActiveInkOverlay(_props, ref): ReactElement {
    const strokeRef = useRef<SVGPathElement>(null);
    const roughRef = useRef<SVGGElement>(null);
    const previewRef = useRef<SVGGElement>(null);
    const pathPoolRef = useRef<SVGPathElement[]>([]);
    const previewPoolRef = useRef<PreviewSlot[]>([]);

    useImperativeHandle(
      ref,
      () => ({
        setDraft(shape: InkShape | null) {
          const strokeEl = strokeRef.current;
          const roughEl = roughRef.current;
          if (!strokeEl || !roughEl) return;
          const pool = pathPoolRef.current;

          if (!shape || shape.kind === "text") {
            clearDraftStroke(strokeEl);
            roughEl.removeAttribute("transform");
            hidePooledPaths(pool, 0);
            return;
          }

          if (shape.kind === "stroke") {
            strokeEl.style.color = shape.color ?? "";
            setTransformAttr(strokeEl, translateTransform(inkPathOrigin(shape)));
            paintFreehand(strokeEl, localizeInkShape(shape));
            roughEl.removeAttribute("transform");
            hidePooledPaths(pool, 0);
            return;
          }

          clearDraftStroke(strokeEl);
          paintRoughDraft(roughEl, pool, shape);
        },
        setPreviewShapes(shapes: readonly InkShape[] | null) {
          const root = previewRef.current;
          if (!root) return;
          const pool = previewPoolRef.current;
          const count = shapes?.length ?? 0;
          for (let i = 0; i < count; i++) {
            let slot = pool[i];
            if (!slot) {
              const outer = document.createElementNS(SVG_NS, "g");
              const inner = document.createElementNS(SVG_NS, "g");
              const pathGroup = document.createElementNS(SVG_NS, "g");
              inner.appendChild(pathGroup);
              outer.appendChild(inner);
              root.appendChild(outer);
              slot = { outer, inner, pathGroup, paths: [], text: null };
              pool.push(slot);
            }
            renderPreviewSlot(slot, shapes![i]!);
          }
          for (let i = count; i < pool.length; i++) {
            const slot = pool[i];
            if (slot && slot.outer.style.display !== "none") slot.outer.style.display = "none";
          }
        },
      }),
      [],
    );

    return (
      <svg className="layer layer--ink layer--ink-draft" aria-hidden="true">
        <g ref={previewRef} />
        <path ref={strokeRef} fill={INK} stroke="none" />
        <g ref={roughRef} />
      </svg>
    );
  }),
);
