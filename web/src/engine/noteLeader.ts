import type { Frame, MarkNoteData } from "../types";
import type { Point, Bounds } from "../../../src/domain/geo";
import { anchorOnBoundary } from "./edgeGeometry";
import { noteAnchor, LEADER_DROP, clampBetween, noteSizeOf } from "./notePlacement";
import { pathPoint } from "./linePath";

export function noteLeader(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): { from: Point; to: Point } {
  const to = noteAnchor(frame, note);
  const y = Math.min(frame.y + frame.h, Math.max(frame.y, to.y));
  const from = to.x >= frame.x + frame.w ? { x: frame.x + frame.w, y } : anchorOnBoundary(frame, to);
  return { from, to };
}

export function leaderPath(box: Bounds, note: Pick<MarkNoteData, "dx" | "dy" | "w" | "h">): string {
  const { from, to } = noteLeader(box, note);
  const { w, h } = noteSizeOf({ note });
  if (to.x >= box.x + box.w) return sidewaysLeader(from, { x: to.x, y: to.y + LEADER_DROP });
  if (to.x + w <= box.x) {
    const start = { x: box.x, y: clampBetween(to.y + LEADER_DROP, box.y, box.y + box.h) };
    return sidewaysLeader(start, { x: to.x + w, y: to.y + LEADER_DROP });
  }
  const endY = to.y >= from.y ? to.y : to.y + h;
  const end = { x: clampBetween(from.x, to.x + LEADER_DROP, to.x + w - LEADER_DROP), y: endY };
  const my = (from.y + end.y) / 2;
  return `M ${pathPoint(from)} C ${pathPoint({ x: from.x, y: my })}, ${pathPoint({ x: end.x, y: my })}, ${pathPoint(end)}`;
}

function sidewaysLeader(start: Point, end: Point): string {
  const mx = (start.x + end.x) / 2;
  return `M ${pathPoint(start)} C ${pathPoint({ x: mx, y: start.y })}, ${pathPoint({ x: mx, y: end.y })}, ${pathPoint(end)}`;
}
