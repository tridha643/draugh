import type { Arrowhead } from "../types";
import type { Point } from "../../../src/domain/geo";

const fmt = (n: number) => Math.round(n * 100) / 100;
export const pathPoint = (p: Point) => `${fmt(p.x)} ${fmt(p.y)}`;

export function arrowHead(tip: Point, from: Point, size = 8): string {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 7;
  const a = { x: tip.x - size * Math.cos(angle - spread), y: tip.y - size * Math.sin(angle - spread) };
  const b = { x: tip.x - size * Math.cos(angle + spread), y: tip.y - size * Math.sin(angle + spread) };
  return `M ${pathPoint(a)} L ${pathPoint(tip)} L ${pathPoint(b)}`;
}

function handle(before: number, after: number): number {
  if (before * after <= 0) return 0;
  return (2 * before * after) / (3 * (before + after));
}

interface Cubic {
  start: Point;
  c1: Point;
  c2: Point;
  end: Point;
}

function cubics(points: readonly Point[]): Cubic[] {
  const handles = points.map((point, i) => {
    const before = points[i - 1];
    const after = points[i + 1];
    if (!before || !after) {
      const a = before ?? point;
      const b = after ?? point;
      return { x: (b.x - a.x) / 3, y: (b.y - a.y) / 3 };
    }
    return {
      x: handle(point.x - before.x, after.x - point.x),
      y: handle(point.y - before.y, after.y - point.y),
    };
  });
  return points.slice(1).map((end, i) => {
    const start = points[i]!;
    const c1 = { x: start.x + handles[i]!.x, y: start.y + handles[i]!.y };
    const c2 = { x: end.x - handles[i + 1]!.x, y: end.y - handles[i + 1]!.y };
    return { start, c1, c2, end };
  });
}

export function cubicPath(points: readonly Point[]): string {
  let d = "M " + pathPoint(points[0]!);
  for (const { c1, c2, end } of cubics(points)) d += ` C ${pathPoint(c1)} ${pathPoint(c2)} ${pathPoint(end)}`;
  return d;
}

export function sampleCubic(points: readonly Point[]): Point[] {
  const path = [points[0]!];
  for (const { start, c1, c2, end } of cubics(points)) {
    for (let i = 1; i < 24; i++) {
      const t = i / 24;
      const u = 1 - t;
      const at = (axis: "x" | "y") =>
        u ** 3 * start[axis] + 3 * u * t * (u * c1[axis] + t * c2[axis]) + t ** 3 * end[axis];
      path.push({ x: at("x"), y: at("y") });
    }
    path.push(end);
  }
  return path;
}

export function pathMidpoint(points: readonly Point[]): Point {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  let remaining = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i]!;
    if (length && remaining <= length) {
      const p = points[i]!;
      const q = points[i + 1]!;
      return { x: p.x + ((q.x - p.x) * remaining) / length, y: p.y + ((q.y - p.y) * remaining) / length };
    }
    remaining -= length;
  }
  return points[0]!;
}

export function markerPath(style: Arrowhead, tip: Point, from: Point, size: number): string {
  if (style === "none" || size === 0) return "";
  if (style === "arrow") return arrowHead(tip, from, size);
  const angle = Math.atan2(from.y - tip.y, from.x - tip.x);
  const dx = size * Math.cos(angle);
  const dy = size * Math.sin(angle);
  const point = (back: number, side = 0) =>
    pathPoint({ x: tip.x + back * dx - side * dy, y: tip.y + back * dy + side * dx });
  switch (style) {
    case "pipe":
      return `M ${point(0, -0.5)} L ${point(0, 0.5)}`;
    case "bar":
      return `M ${point(0, -0.5)} L ${point(0, 0.5)} L ${point(0.22, 0.5)} L ${point(0.22, -0.5)} Z`;
    case "dot": {
      const r = size * 0.35;
      const arc = ` A ${r} ${r} 0 1 1 `;
      return `M ${point(0)}${arc}${point(0.7)}${arc}${point(0)} Z`;
    }
    case "square":
      return `M ${point(0, -0.38)} L ${point(0, 0.38)} L ${point(0.76, 0.38)} L ${point(0.76, -0.38)} Z`;
    case "diamond":
      return `M ${point(0)} L ${point(0.56, 0.4)} L ${point(1.12)} L ${point(0.56, -0.4)} Z`;
    case "inverted":
      return `M ${point(1)} L ${point(0, 0.45)} L ${point(0, -0.45)} Z`;
    case "triangle":
      return `M ${point(0)} L ${point(1, 0.45)} L ${point(1, -0.45)} Z`;
  }
}
