import { OUTLINES } from "../../../src/domain/shape-outlines";
import type { GeoKind, Outline, Bounds, Point } from "../../../src/domain/geo";

export function geoPoints(kind: GeoKind, b: Bounds): [number, number][] {
  return OUTLINES[kind].map(([x, y]) => [b.x + (x * b.w) / 100, b.y + (y * b.h) / 100]);
}

type Pair = [number, number];

const curved = (kind: GeoKind) => kind === "cloud" || kind === "heart" || kind === "oval";
const heartTip = (kind: GeoKind, i: number, length: number) => kind === "heart" && (i === 0 || i === length / 2);

function curveEnds(points: Pair[]): Pair[] {
  return points.map(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]!;
    return [(x + nx) / 2, (y + ny) / 2];
  });
}

export function geoHitPoints(kind: GeoKind, bounds: Bounds, tolerance: number): Pair[] {
  const points = geoPoints(kind, bounds);
  if (!curved(kind)) return points;
  const ends = curveEnds(points);
  const outline: Pair[] = [];
  points.forEach(([x, y], i) => {
    const [ax, ay] = ends.at(i - 1)!;
    const [bx, by] = ends[i]!;
    if (heartTip(kind, i, points.length)) {
      outline.push([x, y], ends[i]!);
      return;
    }
    // why: each subdivision reduces the quadratic chord error by the square of the segment count.
    const bend = Math.hypot(ax - 2 * x + bx, ay - 2 * y + by);
    const steps = Math.min(64, Math.max(1, Math.ceil(Math.sqrt(bend / Math.max(tolerance, 0.25)))));
    for (let j = 1; j <= steps; j++) {
      const t = j / steps;
      const u = 1 - t;
      outline.push([u * u * ax + 2 * u * t * x + t * t * bx, u * u * ay + 2 * u * t * y + t * t * by]);
    }
  });
  return outline;
}

function curvedPath(points: Pair[], kind: GeoKind): string {
  const ends = curveEnds(points);
  let d = "M" + ends.at(-1);
  points.forEach((point, i) => {
    const tip = heartTip(kind, i, points.length);
    d += (tip ? "L" : "Q") + point + " " + ends[i];
  });
  return d + "Z";
}

export function geoPaths(kind: Outline, b: Bounds): { outline: string; detail: string } {
  const { x, y, w, h } = b;
  if (kind === "diamond")
    return {
      outline: `M ${x + w / 2} ${y} L ${x + w} ${y + h / 2} L ${x + w / 2} ${y + h} L ${x} ${y + h / 2} Z`,
      detail: "",
    };
  if (kind === "ellipse")
    return {
      outline: `M ${x} ${y + h / 2} a ${w / 2} ${h / 2} 0 1 0 ${w} 0 a ${w / 2} ${h / 2} 0 1 0 ${-w} 0 Z`,
      detail: "",
    };
  if (kind === "rect") return { outline: `M ${x} ${y} h ${w} v ${h} h ${-w} Z`, detail: "" };
  const points = geoPoints(kind, b);
  const outline = curved(kind) ? curvedPath(points, kind) : "M" + points.join("L") + "Z";
  const at = (x: number, y: number) => `${b.x + b.w * x},${b.y + b.h * y}`;
  let detail = "";
  if (kind === "note") detail = `M${at(0.8, 1)}L${at(0.8, 0.8)}L${at(1, 0.8)}`;
  if (kind === "check-box") detail = `M${at(0.18, 0.51)}L${at(0.42, 0.76)}L${at(0.84, 0.22)}`;
  if (kind === "x-box") detail = `M${at(0.18, 0.18)}L${at(0.82, 0.82)}M${at(0.18, 0.82)}L${at(0.82, 0.18)}`;
  return { outline, detail };
}

export function diamondPoints(bounds: Bounds): [Point, Point, Point, Point] {
  const centerX = bounds.x + bounds.w / 2;
  const centerY = bounds.y + bounds.h / 2;
  return [
    { x: centerX, y: bounds.y },
    { x: bounds.x + bounds.w, y: centerY },
    { x: centerX, y: bounds.y + bounds.h },
    { x: bounds.x, y: centerY },
  ];
}
