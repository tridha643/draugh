import type { Point } from "../../../src/domain/geo";
import type { RigFrame } from "./inkShapeBounds";
import { boundsCenter, rotatePoint } from "./planeGeometry";

export type BoxHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type RigHandle = BoxHandle | "rotate" | EndpointHandle;
export type EndpointHandle = "start" | "end" | "mid" | `waypoint-${number}`;
export function isWaypoint(handle: RigHandle): handle is `waypoint-${number}` {
  return handle.startsWith("waypoint-");
}

export const CORNER_HANDLES: readonly BoxHandle[] = ["nw", "ne", "se", "sw"];
export const EDGE_HANDLES: readonly BoxHandle[] = ["n", "e", "s", "w"];

export function rigHandlePoint(frame: RigFrame, handle: BoxHandle): Point {
  const { bounds, rotation } = frame;
  const x = handleAxisCoordinate(bounds.x, bounds.w, handle.includes("w"), handle.includes("e"));
  const y = handleAxisCoordinate(
    bounds.y,
    bounds.h,
    handle.startsWith("n"),
    handle.startsWith("s"),
  );
  return rotatePoint({ x, y }, boundsCenter(bounds), rotation);
}

function handleAxisCoordinate(
  origin: number,
  size: number,
  atStart: boolean,
  atEnd: boolean,
): number {
  if (atStart) return origin;
  if (atEnd) return origin + size;
  return origin + size / 2;
}

const HANDLE_ANGLE: Readonly<Record<BoxHandle, number>> = {
  e: 0,
  se: 45,
  s: 90,
  sw: 135,
  w: 180,
  nw: 225,
  n: 270,
  ne: 315,
};
const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"] as const;

export function cursorForRigHandle(handle: RigHandle, rotationRad = 0): string {
  if (handle === "rotate") return "grab";
  if (handle === "start" || handle === "end" || handle === "mid" || isWaypoint(handle)) return "move";
  const degrees = HANDLE_ANGLE[handle] + (rotationRad * 180) / Math.PI;
  const octant = ((Math.round(degrees / 45) % 4) + 4) % 4;
  return RESIZE_CURSORS[octant]!;
}
