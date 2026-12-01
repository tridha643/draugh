import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import type { RoughGenerator } from "roughjs/bin/generator";
import { memo, type ReactElement } from "react";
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
  const simulate = points.every((p) => p[2] === 0.5);
  const outline = getStroke(points.map((p) => [p[0], p[1], p[2]]), {
    size,
    thinning: 0.62,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure: simulate,
    start: { taper: size * 2, cap: true },
    end: { taper: size * 3, cap: true },
  });
  if (outline.length < 2) return "";
  const [first] = outline;
  if (!first) return "";
  const parts = [`M ${first[0]?.toFixed(2)} ${first[1]?.toFixed(2)} Q`];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (!a || !b) continue;
    const ax = a[0] ?? 0;
    const ay = a[1] ?? 0;
    parts.push(`${ax.toFixed(2)} ${ay.toFixed(2)} ${((ax + (b[0] ?? 0)) / 2).toFixed(2)} ${((ay + (b[1] ?? 0)) / 2).toFixed(2)}`);
  }
  parts.push("Z");
  return parts.join(" ");
}

interface RoughPath {
  readonly d: string;
  readonly fill: boolean;
}

const roughCache = new WeakMap<object, RoughPath[]>();

function roughPaths(shape: Extract<InkShape, { x1: number }>, strokeWidth: number): RoughPath[] {
  const cached = roughCache.get(shape);
  if (cached) return cached;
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
  const paths = drawables.flatMap((d) => d.sets.map((set) => ({ d: g.opsToPath(set, 2), fill: set.type === "fillSketch" })));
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
  readonly draft: InkShape | null;
  readonly marks: readonly Mark[];
  readonly cards: readonly Card[];
}

/** Human red-pen layer. Lives inside the world transform and stacks natively above every live card. */
export function InkLayer({ ink, draft, marks, cards }: InkLayerProps): ReactElement {
  const hidden = new Set(marks.filter((m) => m.status === "resolved").map((m) => m.id));
  const frames = new Map(cards.map((c) => [c.id, c.frame]));
  return (
    <svg className="layer layer--ink" aria-hidden="true">
      {marks.map((m) => {
        const frame = frames.get(m.cardId);
        if (!frame || !m.note || m.status === "resolved") return null;
        const { from, to } = noteLeader(frame, m.note);
        return <line key={`lead-${m.id}`} className="note-leader" x1={from.x} y1={from.y} x2={to.x} y2={to.y + 14} />;
      })}
      {ink.map((s) => (s.markId && hidden.has(s.markId) ? null : <InkShapeView key={s.id} shape={s} />))}
      {draft && <InkShapeView key={`draft-${draft.id}-${draft.kind === "stroke" ? draft.points.length : 0}`} shape={draft} />}
    </svg>
  );
}
