import { Schema } from "effect";
import { HexColor } from "../../domain/card-edges.ts";
import type { AgentPrimitive, CanvasShape } from "../../domain/canvas-shapes.ts";
import type { BoardState } from "../../domain/board.ts";
import { shapeBounds } from "../../domain/canvas.ts";
import type { Bounds, Point } from "../../domain/geo.ts";
import { OUTLINES } from "../../domain/shape-outlines.ts";
import { escapeHtml } from "../../domain/html-escape.ts";

type Rough = Extract<CanvasShape, { x1: number }>;
const isColor = Schema.is(HexColor);

const label = (text: string, x: number, y: number, size = 16, anchor = "start", stroke = 'stroke="none"'): string =>
  `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="currentColor" ${stroke}>` +
  text
    .split("\n")
    .map((line, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : "1.25em"}">${escapeHtml(line)}</tspan>`)
    .join("") +
  "</text>";

const box = ({ x, y, w, h }: Bounds): string => `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`;

const curveOf = (s: Rough) => (s.routing === "straight" || s.routing === "elbow" ? undefined : s.curve);

const between = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

const middleOf = (s: Rough): Point => {
  const start: Point = { x: s.x1, y: s.y1 };
  const end: Point = { x: s.x2, y: s.y2 };
  const curve = curveOf(s);
  if (curve && !s.waypoints?.length) return between(between(start, end, 0.5), curve, 0.5);
  const runs: { readonly from: Point; readonly to: Point; readonly length: number }[] = [];
  let from = start;
  for (const to of [...(s.waypoints ?? []), end]) {
    runs.push({ from, to, length: Math.hypot(to.x - from.x, to.y - from.y) });
    from = to;
  }
  let left = runs.reduce((sum, run) => sum + run.length, 0) / 2;
  let middle = start;
  for (const run of runs) {
    const step = Math.min(left, run.length);
    if (step) middle = between(run.from, run.to, step / run.length);
    left -= step;
  }
  return middle;
};

const LABEL_SIZE = 16;
const LABEL_GAP = 'stroke="var(--desk-ground)" stroke-width="8" paint-order="stroke"';

const shapeLabel = (s: Rough, cx: number, cy: number): string => {
  if (!s.label) return "";
  if (s.kind !== "line" && s.kind !== "arrow") return label(s.label, cx, cy + 5, LABEL_SIZE, "middle");
  // why: the board writes a connector's label above its middle and clears the line behind it. Agents move labels that look struck through.
  const { x, y } = middleOf(s);
  return label(s.label, x, y - s.label.split("\n").length * LABEL_SIZE * 0.65, LABEL_SIZE, "middle", LABEL_GAP);
};

const connector = (s: Rough): string => {
  const via = s.waypoints?.map((p) => `L${p.x} ${p.y}`).join("") ?? "";
  const curve = curveOf(s);
  const end = curve ? `Q${curve.x} ${curve.y} ` : "L";
  const marker = s.kind === "arrow" && s.arrowheadEnd !== "none" ? ' marker-end="url(#tip)"' : "";
  return `<path d="M${s.x1} ${s.y1}${via}${end}${s.x2} ${s.y2}" fill="none"${marker}/>`;
};

const outline = (s: Rough, b: Bounds, cx: number, cy: number): string => {
  const { kind } = s;
  if (kind === "line" || kind === "arrow") return connector(s);
  if (kind === "rect") return box(b);
  if (kind === "ellipse") return `<ellipse cx="${cx}" cy="${cy}" rx="${b.w / 2}" ry="${b.h / 2}"/>`;
  const vertices =
    kind === "diamond"
      ? ([
          [50, 0],
          [100, 50],
          [50, 100],
          [0, 50],
        ] as const)
      : OUTLINES[kind];
  const points = vertices.map(([x, y]) => `${b.x + (b.w * x) / 100},${b.y + (b.h * y) / 100}`);
  return `<polygon points="${points.join(" ")}"/>`;
};

export const canvasShapeSvg = (s: CanvasShape): string => {
  // why: a canvas color can hold any CSS, including an external SVG paint server.
  const color = isColor(s.color) ? s.color : "var(--desk-ink)";
  const group = `<g color="${color}" opacity="${s.opacity ?? 1}">`;
  if (s.kind === "text") return group + label(s.text, s.x, s.y, s.size) + "</g>";
  if (s.kind === "stroke") {
    const points = s.points.map(([x, y]) => `${x},${y}`).join(" ");
    return `${group}<polyline points="${points}" stroke-width="${s.size}"/></g>`;
  }
  const b = shapeBounds(s);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const rotation = ((s.rotation ?? 0) * 180) / Math.PI;
  const filled = s.fillStyle === undefined ? s.fill : s.fillStyle !== "none";
  return `${group}<g transform="rotate(${rotation} ${cx} ${cy})" stroke-width="${s.strokeWidth ?? 2}"><g fill="${filled ? "currentColor" : "none"}" fill-opacity=".18">${outline(s, b, cx, cy)}</g>${shapeLabel(s, cx, cy)}</g></g>`;
};

const primitive = (p: AgentPrimitive): string => {
  if (p.kind === "text") return canvasShapeSvg({ ...p, seed: 0, kind: "text", text: p.text ?? "", size: 16 });
  return canvasShapeSvg({
    ...p,
    kind: p.kind === "frame" ? "rect" : p.kind,
    seed: 0,
    x1: p.x,
    y1: p.y,
    x2: p.x + p.w,
    y2: p.y + p.h,
    ...(p.text && { label: p.text }),
  });
};

export const canvasSvg = (board: BoardState, b: Bounds): string =>
  [
    `<svg width="${b.w}" height="${b.h}" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" font-family="system-ui">`,
    '<defs><marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" stroke="none" fill="context-stroke"/></marker></defs>',
    '<g color="var(--desk-soft)" stroke-dasharray="8 5">',
    ...board.canvasFrames.map((f) => box(f) + label(f.name, f.x + 8, f.y + 21)),
    '</g><g color="var(--desk-accent)">',
    ...board.cards.map(({ frame, title }) => box(frame) + label(title, frame.x + 8, frame.y + 21)),
    "</g>",
    ...board.agentPrimitives.map(primitive),
    ...board.canvasShapes.map(canvasShapeSvg),
    "</svg>",
  ].join("");
