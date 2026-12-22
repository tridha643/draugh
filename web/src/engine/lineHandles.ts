import type { Point } from "../../../src/domain/geo";
import { pathMidpoint } from "./linePath";
import type { RigLineShape } from "./rigShapes";
import { boundsCenter, rotatePoint, snapAngle } from "./planeGeometry";
import { curveControl, linePolyline, controlThrough, lineRouting } from "./lineRouting";
import { inkShapeBounds } from "./inkShapeBounds";
import { isWaypoint, type EndpointHandle } from "./rigHandles";

export function lineMidpoint(shape: RigLineShape): Point {
  const control = curveControl(shape);
  const midpoint: Point = shape.waypoints?.length ? pathMidpoint(linePolyline(shape)) : control
    ? {
        x: 0.25 * shape.x1 + 0.5 * control.x + 0.25 * shape.x2,
        y: 0.25 * shape.y1 + 0.5 * control.y + 0.25 * shape.y2,
      }
    : { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
  const rotation = shape.rotation ?? 0;
  return rotation === 0 ? midpoint : rotatePoint(midpoint, boundsCenter(inkShapeBounds(shape)), rotation);
}

export function lineEndpoints(shape: RigLineShape): {
  readonly start: Point;
  readonly end: Point;
} {
  const rotation = shape.rotation ?? 0;
  const start = { x: shape.x1, y: shape.y1 };
  const end = { x: shape.x2, y: shape.y2 };
  if (rotation === 0) return { start, end };
  const center = boundsCenter(inkShapeBounds(shape));
  return {
    start: rotatePoint(start, center, rotation),
    end: rotatePoint(end, center, rotation),
  };
}

export function moveEndpoint<S extends RigLineShape>(
  shape: S,
  handle: EndpointHandle,
  pointer: Point,
  shiftKey = false,
): S {
  if (isWaypoint(handle)) return editWaypoint(shape, handle, pointer);
  const { start, end } = lineEndpoints(shape);
  if (handle === "mid") {
    return {
      ...shape,
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
      rotation: 0,
      curve: controlThrough(pointer, start, end),
      routing: "curved",
    };
  }
  const knots = worldWaypoints(shape);
  const draggedFrom = (neighbor: Point): Point => (shiftKey ? snapEndpointAngle(neighbor, pointer) : pointer);
  return handle === "start"
    ? withWorldEndpoints(shape, draggedFrom(knots[0] ?? end), end, knots)
    : withWorldEndpoints(shape, start, draggedFrom(knots.at(-1) ?? start), knots);
}

function withWorldEndpoints<S extends RigLineShape>(shape: S, start: Point, end: Point, knots: readonly Point[]): S {
  const curve = shape.curve && rotatePoint(shape.curve, boundsCenter(inkShapeBounds(shape)), shape.rotation ?? 0);
  return {
    ...shape,
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    rotation: 0,
    ...(curve ? { curve } : {}),
    ...(knots.length ? { waypoints: knots } : {}),
  };
}

export function worldWaypoints(shape: RigLineShape): readonly Point[] {
  const points = shape.waypoints ?? [];
  const rotation = shape.rotation;
  if (!rotation || !points.length) return points;
  const center = boundsCenter(inkShapeBounds(shape));
  return points.map((p) => rotatePoint(p, center, rotation));
}

export function lineVertices(shape: RigLineShape): Point[] {
  const { start, end } = lineEndpoints(shape);
  return [start, ...worldWaypoints(shape), end];
}

function editedWaypoints(
  shape: RigLineShape,
  handle: EndpointHandle,
  pointer: Point | null,
  insert: boolean,
): readonly Point[] | null {
  const points = [...worldWaypoints(shape)];
  const index = isWaypoint(handle) ? Number(handle.slice("waypoint-".length)) : -1;
  if (insert) {
    if (!pointer || points.length >= 4096) return null;
    points.splice(handle === "end" ? points.length : index + 1, 0, pointer);
    return points;
  }
  if (!points[index]) return null;
  if (pointer) points[index] = pointer;
  else points.splice(index, 1);
  return points;
}

export function editWaypoint<S extends RigLineShape>(
  shape: S,
  handle: EndpointHandle,
  pointer: Point | null,
  insert = false,
): S {
  const points = editedWaypoints(shape, handle, pointer, insert);
  if (!points) return shape;
  const { start, end } = lineEndpoints(shape);
  const waypoints = points.length ? points : undefined;
  const routing = waypoints ? lineRouting(shape) : "straight";
  return {
    ...shape,
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    rotation: 0,
    curve: undefined,
    waypoints,
    routing,
    spline: waypoints && (routing === "curved" ? "cubic" : "line"),
  };
}

function snapEndpointAngle(fixedEnd: Point, pointer: Point): Point {
  const length = Math.hypot(pointer.x - fixedEnd.x, pointer.y - fixedEnd.y);
  const snappedAngle = snapAngle(Math.atan2(pointer.y - fixedEnd.y, pointer.x - fixedEnd.x));
  return {
    x: fixedEnd.x + Math.cos(snappedAngle) * length,
    y: fixedEnd.y + Math.sin(snappedAngle) * length,
  };
}
