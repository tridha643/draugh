import { OUTLINES } from "../../../src/domain/shape-outlines";
import type { GeoKind, Outline, Bounds, Point } from "../../../src/domain/geo";

export function geoPoints(kind: GeoKind, b: Bounds): [number, number][] {
  return OUTLINES[kind].map(([x, y]) => [b.x + (x * b.w) / 100, b.y + (y * b.h) / 100]);
}

function curvedPath(points: [number, number][], heart: boolean): string {
  const ends = points.map(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]!;
    return [(x + nx) / 2, (y + ny) / 2];
  });
  let d = "M" + ends.at(-1);
  points.forEach((point, i) => {
    const tip = heart && (i === 0 || i === points.length / 2);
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
  const curved = kind === "cloud" || kind === "heart" || kind === "oval";
  const outline = curved ? curvedPath(points, kind === "heart") : "M" + points.join("L") + "Z";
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
