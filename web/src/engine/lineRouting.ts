import type { Point } from "../../../src/domain/geo";
import type { LineRouting } from "../../../src/domain/board-values";
import { cubicPath, markerPath, pathPoint, sampleCubic } from "./linePath";
import type { RigRoughShape, RigLineShape } from "./rigShapes";

const CURVE_SAMPLES = 24;

export function lineRouting(shape: RigRoughShape): LineRouting {
  if (shape.routing === "elbow") return "elbow";
  if (shape.waypoints?.length) return shape.spline === "cubic" || shape.routing === "curved" ? "curved" : "straight";
  if (shape.routing === "straight") return "straight";
  return shape.curve ? "curved" : "straight";
}

export function curveControl(shape: RigRoughShape): Point | null {
  return !shape.waypoints?.length && lineRouting(shape) === "curved" && shape.curve ? shape.curve : null;
}

export function elbowPoints(
  shape: Pick<RigRoughShape, "x1" | "y1" | "x2" | "y2">,
): readonly Point[] {
  const midX = (shape.x1 + shape.x2) / 2;
  return [
    { x: shape.x1, y: shape.y1 },
    { x: midX, y: shape.y1 },
    { x: midX, y: shape.y2 },
    { x: shape.x2, y: shape.y2 },
  ];
}

function lineKnots(shape: RigRoughShape): Point[] {
  const knots = [{ x: shape.x1, y: shape.y1 }, ...(shape.waypoints ?? []), { x: shape.x2, y: shape.y2 }];
  if (shape.routing !== "elbow") return knots;
  const points = [knots[0]!];
  for (let i = 1; i < knots.length; i++) {
    const start = knots[i - 1]!;
    const end = knots[i]!;
    const midX = (start.x + end.x) / 2;
    points.push({ x: midX, y: start.y }, { x: midX, y: end.y }, end);
  }
  return points;
}

export function arrowTangentFrom(shape: RigRoughShape, atStart = false): Point {
  const tip = atStart ? { x: shape.x1, y: shape.y1 } : { x: shape.x2, y: shape.y2 };
  const different = (p: Point) => p.x !== tip.x || p.y !== tip.y;
  const control = curveControl(shape);
  if (control && different(control)) return control;
  const knots = lineKnots(shape);
  return (atStart ? knots.find(different) : knots.findLast(different)) ?? tip;
}

export function arrowHeadLength(shape: RigRoughShape, atStart = false): number {
  const adjacent = shape.waypoints?.length ? arrowTangentFrom(shape, atStart) : { x: shape.x1, y: shape.y1 };
  const tip = shape.waypoints?.length && atStart ? { x: shape.x1, y: shape.y1 } : { x: shape.x2, y: shape.y2 };
  return Math.min(18, Math.hypot(tip.x - adjacent.x, tip.y - adjacent.y) * 0.35);
}

function smoothShaft(shape: RigLineShape): string {
  const routing = lineRouting(shape);
  if (shape.waypoints?.length) {
    const knots = lineKnots(shape);
    return routing === "curved" ? cubicPath(knots) : "M " + knots.map(pathPoint).join(" L ");
  }
  const moveCmd = "M " + pathPoint({ x: shape.x1, y: shape.y1 });
  if (routing === "elbow") {
    const midX = round2((shape.x1 + shape.x2) / 2);
    return `${moveCmd} H ${midX} V ${round2(shape.y2)} H ${round2(shape.x2)}`;
  }
  const control = curveControl(shape);
  const end = pathPoint({ x: shape.x2, y: shape.y2 });
  return control ? `${moveCmd} Q ${pathPoint(control)} ${end}` : `${moveCmd} L ${end}`;
}

export function smoothLinePaths(shape: RigLineShape) {
  const start = { x: shape.x1, y: shape.y1 };
  const end = { x: shape.x2, y: shape.y2 };
  const endStyle = shape.arrowheadEnd ?? (shape.kind === "arrow" ? "arrow" : "none");
  const head = endStyle === "none" ? "" : markerPath(endStyle, end, arrowTangentFrom(shape), arrowHeadLength(shape));
  const tail = !shape.arrowheadStart || shape.arrowheadStart === "none" ? "" :
    markerPath(shape.arrowheadStart, start, arrowTangentFrom(shape, true), arrowHeadLength(shape, true));
  return { shaft: smoothShaft(shape), head, tail };
}

export function linePolyline(shape: RigRoughShape): readonly Point[] {
  if (shape.waypoints?.length) {
    const knots = lineKnots(shape);
    return lineRouting(shape) === "curved" ? sampleCubic(knots) : knots;
  }
  if (lineRouting(shape) === "elbow") return elbowPoints(shape);
  const control = curveControl(shape);
  if (!control) {
    return [
      { x: shape.x1, y: shape.y1 },
      { x: shape.x2, y: shape.y2 },
    ];
  }
  const sampled: Point[] = [];
  for (let step = 0; step <= CURVE_SAMPLES; step++) {
    const t = step / CURVE_SAMPLES;
    sampled.push({
      x: evalQuadratic(shape.x1, control.x, shape.x2, t),
      y: evalQuadratic(shape.y1, control.y, shape.y2, t),
    });
  }
  return sampled;
}

export function controlThrough(midpoint: Point, start: Point, end: Point): Point {
  return {
    x: 2 * midpoint.x - 0.5 * (start.x + end.x),
    y: 2 * midpoint.y - 0.5 * (start.y + end.y),
  };
}

export function setLineRouting<S extends RigLineShape>(shape: S, routing: LineRouting): S {
  if (shape.waypoints?.length) {
    return { ...shape, curve: undefined, routing, spline: routing === "curved" ? "cubic" : "line" };
  }
  if (routing === "straight" || routing === "elbow") {
    return { ...shape, curve: undefined, routing };
  }
  if (shape.curve) return { ...shape, routing: "curved" };
  const dx = shape.x2 - shape.x1;
  const dy = shape.y2 - shape.y1;
  const bowedMidpoint = {
    x: (shape.x1 + shape.x2) / 2 + dy * 0.2,
    y: (shape.y1 + shape.y2) / 2 - dx * 0.2,
  };
  return {
    ...shape,
    curve: controlThrough(bowedMidpoint, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }),
    routing: "curved",
  };
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

export function evalQuadratic(start: number, control: number, end: number, t: number): number {
  const inverse = 1 - t;
  return inverse * inverse * start + 2 * inverse * t * control + t * t * end;
}
