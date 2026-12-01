import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import type { RoughGenerator } from "roughjs/bin/generator";
import { forwardRef, memo, useImperativeHandle, useMemo, useRef, type ReactElement } from "react";
import { noteLeader } from "../engine/bindings";
import type { Card, InkPoint, InkShape, Mark } from "../types";

const SVG_NS = "http://www.w3.org/2000/svg";
const INK = "currentColor";

let generator: RoughGenerator | null = null;
/** rough.svg's generator, created lazily against a detached <svg> so paths render through React. */
function roughGen(): RoughGenerator {
  generator ??= rough.svg(document.createElementNS(SVG_NS, "svg")).generator;
  return generator;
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

interface RoughPath {
  readonly d: string;
  readonly fill: boolean;
}

const roughCache = new WeakMap<object, RoughPath[]>();

function computeRoughPaths(shape: Extract<InkShape, { x1: number }>, strokeWidth: number): RoughPath[] {
  const g = roughGen();
  const opts = {
    seed: shape.seed,
    stroke: INK,
    strokeWidth,
    roughness: 1.1,
    bowing: 1.2,
    fill: shape.fill ? INK : undefined,
    fillStyle: "hachure",
    hachureGap: 7,
    hachureAngle: -41,
    fillWeight: 0.7,
  };
  const { x1, y1, x2, y2 } = shape;
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const drawables =
    shape.kind === "rect"
      ? [g.rectangle(x, y, w, h, opts)]
      : shape.kind === "ellipse"
        ? [g.ellipse(x + w / 2, y + h / 2, w, h, opts)]
        : [g.line(x1, y1, x2, y2, opts), ...(shape.kind === "arrow" ? arrowHeadLines(g, shape, opts) : [])];
  return drawables.flatMap((d) => d.sets.map((set) => ({ d: g.opsToPath(set, 2), fill: set.type === "fillSketch" })));
}

function roughPaths(shape: Extract<InkShape, { x1: number }>, strokeWidth: number): RoughPath[] {
  const cached = roughCache.get(shape);
  if (cached) return cached;
  const paths = computeRoughPaths(shape, strokeWidth);
  roughCache.set(shape, paths);
  return paths;
}

function arrowHeadLines(g: RoughGenerator, s: { x1: number; y1: number; x2: number; y2: number }, opts: object) {
  const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const len = Math.min(18, Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * 0.35);
  return [-1, 1].map((sign) => {
    const a = angle + Math.PI - (sign * Math.PI) / 7;
    return g.line(s.x2, s.y2, s.x2 + Math.cos(a) * len, s.y2 + Math.sin(a) * len, opts);
  });
}

const strokeCache = new WeakMap<object, string>();

function cachedStroke(shape: Extract<InkShape, { kind: "stroke" }>): string {
  const hit = strokeCache.get(shape);
  if (hit !== undefined) return hit;
  const d = strokePath(shape.points, shape.size);
  strokeCache.set(shape, d);
  return d;
}

export const InkShapeView = memo(function InkShapeView({ shape }: { readonly shape: InkShape }): ReactElement | null {
  if (shape.kind === "stroke") return <path d={cachedStroke(shape)} fill={INK} stroke="none" />;
  if (shape.kind === "text") {
    return (
      <text x={shape.x} y={shape.y} className="ink-text" fontSize={shape.size} fill={INK}>
        {shape.text}
      </text>
    );
  }
  return (
    <g>
      {roughPaths(shape, 1.6).map((p, i) => (
        <path key={i} d={p.d} fill="none" stroke={INK} strokeWidth={p.fill ? 0.7 : 1.6} strokeLinecap="round" opacity={p.fill ? 0.38 : 1} />
      ))}
    </g>
  );
});

interface InkLayerProps {
  readonly ink: readonly InkShape[];
  readonly marks: readonly Mark[];
  readonly cards: readonly Card[];
}

/**
 * Memoized committed human red-pen layer. Lives inside the world transform and stacks above every live card.
 * Completely isolated from the live active stroke overlay so drawing never re-renders or re-diffs existing shapes.
 */
export const InkLayer = memo(function InkLayer({ ink, marks, cards }: InkLayerProps): ReactElement {
  const hidden = useMemo(() => {
    const set = new Set<string>();
    for (const m of marks) {
      if (m.status === "resolved") set.add(m.id);
    }
    return set;
  }, [marks]);

  const frames = useMemo(() => new Map(cards.map((c) => [c.id, c.frame])), [cards]);

  return (
    <svg className="layer layer--ink" aria-hidden="true">
      {marks.map((m) => {
        const frame = frames.get(m.cardId);
        if (!frame || !m.note || m.status === "resolved") return null;
        const { from, to } = noteLeader(frame, m.note);
        return <line key={`lead-${m.id}`} data-leader-mark={m.id} className="note-leader" x1={from.x} y1={from.y} x2={to.x} y2={to.y + 14} />;
      })}
      {ink.map((s) => (s.markId && hidden.has(s.markId) ? null : <InkShapeView key={s.id} shape={s} />))}
    </svg>
  );
});

export interface ActiveInkOverlayHandle {
  setDraft(shape: InkShape | null): void;
}

/**
 * Zero-React-re-render overlay for the active pen stroke or rough shape being drawn.
 * Mutates a single persistent SVG path/group directly via DOM refs on rAF.
 */
export const ActiveInkOverlay = memo(
  forwardRef<ActiveInkOverlayHandle>(function ActiveInkOverlay(_props, ref): ReactElement {
    const strokeRef = useRef<SVGPathElement>(null);
    const roughRef = useRef<SVGGElement>(null);
    const pathPoolRef = useRef<SVGPathElement[]>([]);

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
          const paths = computeRoughPaths(shape, 1.6);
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
            el.style.display = "";
            el.setAttribute("d", spec.d);
            el.setAttribute("stroke-width", spec.fill ? "0.7" : "1.6");
            el.setAttribute("opacity", spec.fill ? "0.38" : "1");
          }
          for (let i = paths.length; i < pool.length; i++) {
            const p = pool[i];
            if (p && p.style.display !== "none") p.style.display = "none";
          }
        },
      }),
      [],
    );

    return (
      <svg className="layer layer--ink layer--ink-draft" aria-hidden="true">
        <path ref={strokeRef} fill={INK} stroke="none" />
        <g ref={roughRef} />
      </svg>
    );
  }),
);
