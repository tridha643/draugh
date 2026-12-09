import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import type { Options } from "roughjs/bin/core";
import type { RoughGenerator } from "roughjs/bin/generator";
import { forwardRef, memo, useImperativeHandle, useMemo, useRef, type ReactElement } from "react";
import { primitiveToInk } from "../engine/agentCanvas";
import { createInkPathCache } from "../engine/inkPathCache";
import { leaderPath, noteTargetBounds, type TargetLookup } from "../engine/notes";
import { diamondPoints, fillStyleOf } from "../engine/interaction";
import { arrowHeadLength, arrowTangentFrom, curveControl, elbowPoints, isLineShape, lineRouting, shapeBounds as rigShapeBounds, smoothLinePaths } from "../engine/rigging";
import type { AgentPrimitive, Bounds, Frame, InkPoint, InkShape, Mark, Point } from "../types";

const SVG_NS = "http://www.w3.org/2000/svg";
const INK = "currentColor";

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
export function strokePath(points: readonly InkPoint[], size: number): string {
  const len = points.length;
  if (len === 0) return "";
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
interface RoughPath {
  readonly d: string;
  readonly kind: "stroke" | "sketch" | "solid";
}

const PATH_KINDS: Readonly<Record<string, RoughPath["kind"]>> = { fillSketch: "sketch", fillPath: "solid" };
const pathKind = (type: string): RoughPath["kind"] => PATH_KINDS[type] ?? "stroke";

/** SVG presentation per rough path kind: fill washes stay translucent so the work underneath still reads. */
export const ROUGH_STYLE: Record<RoughPath["kind"], { fill: string; stroke: string; width: string; opacity: string }> = {
  stroke: { fill: "none", stroke: INK, width: "1.6", opacity: "1" },
  sketch: { fill: "none", stroke: INK, width: "0.7", opacity: "0.38" },
  solid: { fill: INK, stroke: "none", width: "0", opacity: "0.2" },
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

/** `smooth` lines and arrows: one crisp vector shaft plus a vector chevron head, no roughjs jitter. */
function smoothPaths(shape: Extract<InkShape, { x1: number }> & { kind: "line" | "arrow" }): RoughPath[] {
  const { shaft, head } = smoothLinePaths(shape);
  return head ? [{ d: shaft, kind: "stroke" }, { d: head, kind: "stroke" }] : [{ d: shaft, kind: "stroke" }];
}

function computeRoughPaths(shape: Extract<InkShape, { x1: number }>, strokeWidth = roughStrokeWidth(shape)): RoughPath[] {
  if (isLineShape(shape) && shape.strokeStyle === "smooth") return smoothPaths(shape);
  const g = roughGen();
  const style = fillStyleOf(shape);
  const opts = {
    seed: shape.seed,
    stroke: INK,
    strokeWidth,
    roughness: 1.1,
    bowing: 1.2,
    fill: style === "none" ? undefined : INK,
    fillStyle: style === "none" ? "hachure" : style,
    hachureGap: style === "cross-hatch" ? 9 : 7,
    hachureAngle: -41,
    fillWeight: 0.7,
  };
  const { x1, y1, x2, y2 } = shape;
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const drawables = roughDrawables(g, shape, { x, y, w, h }, opts);
  return drawables.flatMap((d) => d.sets.map((set) => ({ d: g.opsToPath(set, 2), kind: pathKind(set.type) })));
}

function roughDrawables(g: RoughGenerator, shape: Extract<InkShape, { x1: number }>, b: Bounds, opts: Options) {
  switch (shape.kind) {
    case "rect":
      return [g.rectangle(b.x, b.y, b.w, b.h, opts)];
    case "diamond":
      return [g.polygon(diamondPoints(b).map((p): [number, number] => [p.x, p.y]), opts)];
    case "ellipse":
      return [g.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, opts)];
    default:
      return lineDrawables(g, shape, opts);
  }
}

/** Straight, curved (quadratic through `curve`) or elbow (orthogonal) shaft, plus an arrowhead aligned with the final tangent. */
function lineDrawables(g: RoughGenerator, shape: Extract<InkShape, { x1: number }>, opts: Options) {
  const routing = lineRouting(shape);
  const c = curveControl(shape);
  let shaft;
  if (routing === "elbow") {
    shaft = g.linearPath(
      elbowPoints(shape).map((p): [number, number] => [p.x, p.y]),
      opts,
    );
  } else if (c) {
    shaft = g.path(`M ${shape.x1} ${shape.y1} Q ${c.x} ${c.y} ${shape.x2} ${shape.y2}`, opts);
  } else {
    shaft = g.line(shape.x1, shape.y1, shape.x2, shape.y2, opts);
  }
  if (shape.kind !== "arrow") return [shaft];
  return [shaft, ...arrowHeadLines(g, arrowTangentFrom(shape), { x: shape.x2, y: shape.y2 }, arrowHeadLength(shape), opts)];
}

function roughPaths(shape: Extract<InkShape, { x1: number }>): RoughPath[] {
  return roughCache.get(shape, () => computeRoughPaths(shape));
}

function arrowHeadLines(g: RoughGenerator, from: Point, tip: Point, len: number, opts: Options) {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  return [-1, 1].map((sign) => {
    const a = angle + Math.PI - (sign * Math.PI) / 7;
    return g.line(tip.x, tip.y, tip.x + Math.cos(a) * len, tip.y + Math.sin(a) * len, opts);
  });
}

function cachedStroke(shape: Extract<InkShape, { kind: "stroke" }>): string {
  return strokeCache.get(shape, () => strokePath(shape.points, (shape.size * (shape.strokeWidth ?? DEFAULT_STROKE_WIDTH)) / DEFAULT_STROKE_WIDTH));
}

function ShapeBody({ shape }: { readonly shape: InkShape }): ReactElement {
  if (shape.kind === "stroke") return <path d={cachedStroke(shape)} fill={INK} stroke="none" />;
  if (shape.kind === "text") {
    return (
      <text x={shape.x} y={shape.y} className="ink-text" data-font={shape.fontFamily ?? "excalidraw"} fontSize={shape.size} fill={INK}>
        {shape.text.split("\n").map((line, i) => (
          <tspan key={i} x={shape.x} dy={i === 0 ? 0 : "1.35em"}>
            {line}
          </tspan>
        ))}
      </text>
    );
  }
  return (
    <>
      {roughPaths(shape).map((p, i) => {
        const s = ROUGH_STYLE[p.kind];
        const width = p.kind === "stroke" ? roughStrokeWidth(shape) : s.width;
        return <path key={i} d={p.d} fill={s.fill} stroke={s.stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" opacity={s.opacity} />;
      })}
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
      data-stroke-style={shape.kind === "line" || shape.kind === "arrow" ? (shape.strokeStyle ?? "sketchy") : undefined}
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
export const InkLayer = memo(function InkLayer({ ink, marks, targets, cardFrames, clippedIds }: InkLayerProps): ReactElement {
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
    <svg className="layer layer--ink" aria-hidden="true">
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
            {shapes.map((s) => (
              <InkShapeView key={s.id} shape={s} />
            ))}
          </g>
        </g>
      ))}
      {free.map((s) => (
        <InkShapeView key={s.id} shape={s} />
      ))}
    </svg>
  );
});

/** Agent `canvas_draw` shapes, arrows, and labels: same hand-drawn rendering as the human's ink, in agent cobalt. */
export const AgentInkLayer = memo(function AgentInkLayer({ primitives }: { readonly primitives: readonly AgentPrimitive[] }): ReactElement {
  const shapes = useMemo(() => primitives.flatMap((p) => primitiveToInk(p) ?? []), [primitives]);
  return (
    <svg className="layer layer--ink layer--agent" aria-hidden="true">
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
  readonly paths: SVGPathElement[];
  text: SVGTextElement | null;
}

function renderPreviewSlot(slot: PreviewSlot, shape: InkShape): void {
  const color = shape.color && shape.color !== "currentColor" ? shape.color : "";
  slot.outer.style.display = "";
  slot.outer.style.color = color;
  if (shape.opacity === undefined || shape.opacity === 1) slot.outer.removeAttribute("opacity");
  else slot.outer.setAttribute("opacity", String(shape.opacity));
  const rot = inkRotateTransform(shape);
  if (rot) slot.inner.setAttribute("transform", rot);
  else slot.inner.removeAttribute("transform");

  if (shape.kind === "text") {
    for (let i = 0; i < slot.paths.length; i++) slot.paths[i]!.style.display = "none";
    let textEl = slot.text;
    if (!textEl) {
      textEl = document.createElementNS(SVG_NS, "text");
      textEl.setAttribute("class", "ink-text");
      textEl.setAttribute("fill", INK);
      slot.inner.appendChild(textEl);
      slot.text = textEl;
    }
    textEl.style.display = "";
    textEl.setAttribute("x", String(shape.x));
    textEl.setAttribute("y", String(shape.y));
    textEl.setAttribute("font-size", String(shape.size));
    textEl.setAttribute("data-font", shape.fontFamily ?? "excalidraw");
    const lines = shape.text.split("\n");
    while (textEl.childNodes.length > lines.length) textEl.removeChild(textEl.lastChild!);
    for (let i = 0; i < lines.length; i++) {
      let tspan = textEl.childNodes[i] as SVGTSpanElement | undefined;
      if (!tspan) {
        tspan = document.createElementNS(SVG_NS, "tspan");
        textEl.appendChild(tspan);
      }
      tspan.setAttribute("x", String(shape.x));
      tspan.setAttribute("dy", i === 0 ? "0" : "1.35em");
      tspan.textContent = lines[i] ?? "";
    }
    return;
  }

  if (slot.text) slot.text.style.display = "none";

  if (shape.kind === "stroke") {
    const d = strokePath(shape.points, (shape.size * (shape.strokeWidth ?? DEFAULT_STROKE_WIDTH)) / DEFAULT_STROKE_WIDTH);
    let el = slot.paths[0];
    if (!el) {
      el = document.createElementNS(SVG_NS, "path");
      slot.inner.appendChild(el);
      slot.paths.push(el);
    }
    el.style.display = "";
    el.setAttribute("d", d);
    el.setAttribute("fill", INK);
    el.setAttribute("stroke", "none");
    el.removeAttribute("stroke-width");
    el.removeAttribute("opacity");
    for (let i = 1; i < slot.paths.length; i++) slot.paths[i]!.style.display = "none";
    return;
  }

  const paths = computeRoughPaths(shape);
  const strokeW = String(roughStrokeWidth(shape));
  for (let i = 0; i < paths.length; i++) {
    const spec = paths[i]!;
    let el = slot.paths[i];
    if (!el) {
      el = document.createElementNS(SVG_NS, "path");
      el.setAttribute("stroke-linecap", "round");
      el.setAttribute("stroke-linejoin", "round");
      slot.inner.appendChild(el);
      slot.paths.push(el);
    }
    const s = ROUGH_STYLE[spec.kind];
    el.style.display = "";
    el.setAttribute("d", spec.d);
    el.setAttribute("fill", s.fill);
    el.setAttribute("stroke", s.stroke);
    el.setAttribute("stroke-width", spec.kind === "stroke" ? strokeW : s.width);
    el.setAttribute("opacity", s.opacity);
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

          if (!shape || shape.kind === "text") {
            if (strokeEl.getAttribute("d")) strokeEl.removeAttribute("d");
            const pool = pathPoolRef.current;
            for (let i = 0; i < pool.length; i++) {
              const p = pool[i];
              if (p && p.style.display !== "none") p.style.display = "none";
            }
            return;
          }

          if (shape.kind === "stroke") {
            const d = strokePath(shape.points, shape.size);
            if (d) strokeEl.setAttribute("d", d);
            else strokeEl.removeAttribute("d");
            const pool = pathPoolRef.current;
            for (let i = 0; i < pool.length; i++) {
              const p = pool[i];
              if (p && p.style.display !== "none") p.style.display = "none";
            }
            return;
          }

          if (strokeEl.getAttribute("d")) strokeEl.removeAttribute("d");
          const paths = computeRoughPaths(shape);
          const pool = pathPoolRef.current;
          for (let i = 0; i < paths.length; i++) {
            const spec = paths[i];
            if (!spec) continue;
            let el = pool[i];
            if (!el) {
              el = document.createElementNS(SVG_NS, "path");
              el.setAttribute("fill", "none");
              el.setAttribute("stroke", INK);
              el.setAttribute("stroke-linecap", "round");
              roughEl.appendChild(el);
              pool.push(el);
            }
            const s = ROUGH_STYLE[spec.kind];
            el.style.display = "";
            el.setAttribute("d", spec.d);
            el.setAttribute("fill", s.fill);
            el.setAttribute("stroke", s.stroke);
            el.setAttribute("stroke-width", s.width);
            el.setAttribute("opacity", s.opacity);
          }
          for (let i = paths.length; i < pool.length; i++) {
            const p = pool[i];
            if (p && p.style.display !== "none") p.style.display = "none";
          }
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
              outer.appendChild(inner);
              root.appendChild(outer);
              slot = { outer, inner, paths: [], text: null };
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
