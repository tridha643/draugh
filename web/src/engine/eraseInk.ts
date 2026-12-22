import { editableInk, isItemLocked, parentState } from "./structure";
import { isInsideBox } from "./planeGeometry";
import type { Board, CanvasFrame, InkShape } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { hitTestInkSegment, segmentToSegmentDistance } from "./inkHitTest";
import { frameEdgeAt, deleteFrame, isOnFrameEdge } from "./canvasFrames";

export interface InkProbe {
  readonly from?: Point;
  readonly visual?: readonly InkShape[];
}

function segmentEntry(delta: number, near: number, far: number): number {
  if (delta === 0) return near > 0 || far < 0 ? Infinity : 0;
  return (delta > 0 ? near : far) / delta;
}

function segmentExit(delta: number, near: number, far: number): number {
  if (delta === 0) return 1;
  return (delta > 0 ? far : near) / delta;
}

function visibleSegment(from: Point, to: Point, clip: Bounds): [Point, Point] | null {
  if (clip.w <= 0 || clip.h <= 0) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const left = clip.x - from.x;
  const top = clip.y - from.y;
  const start = Math.max(0, segmentEntry(dx, left, left + clip.w), segmentEntry(dy, top, top + clip.h));
  const end = Math.min(1, segmentExit(dx, left, left + clip.w), segmentExit(dy, top, top + clip.h));
  if (start > end) return null;
  const at = (t: number) => ({ x: from.x + dx * t, y: from.y + dy * t });
  return [at(start), at(end)];
}

function eraserTouches(frames: readonly CanvasFrame[], shape: InkShape, from: Point, to: Point, radius: number): boolean {
  if (isItemLocked(frames, shape)) return false;
  const { clip } = parentState(frames, shape);
  const segment = clip && visibleSegment(from, to, clip);
  if (segment === null) return false;
  const tolerance = shape.kind === "text" ? 0 : radius;
  return hitTestInkSegment(shape, segment?.[0] ?? from, segment?.[1] ?? to, tolerance);
}

export function eraseAt(board: Board, point: Point, radius: number, probe: InkProbe = {}): Board {
  const from = probe.from ?? point;
  const hitIds = new Set<string>();
  for (const shape of probe.visual ?? board.ink) {
    if (eraserTouches(board.frames, shape, from, point, radius)) hitIds.add(shape.id);
  }
  const next = hitIds.size === 0 ? board : deleteInk(board, hitIds);
  const hitFrameId = frameEdgeAlong(board.frames, from, point, radius);
  return hitFrameId === null ? next : deleteFrame(next, hitFrameId);
}

export function deleteInk(board: Board, ids: ReadonlySet<string>): Board {
  const selected = editableInk(board, ids);
  const ink = board.ink.filter((shape) => !selected.has(shape.id));
  return ink.length === board.ink.length ? board : { ...board, ink };
}

function segmentNearFrameEdge(frame: CanvasFrame, from: Point, to: Point, tolerance: number): boolean {
  const xs = [frame.x, frame.x + frame.w, frame.x + frame.w, frame.x];
  const ys = [frame.y, frame.y, frame.y + frame.h, frame.y + frame.h];
  for (let i = 0, j = 3; i < 4; j = i++) {
    if (segmentToSegmentDistance(from, to, xs[j]!, ys[j]!, xs[i]!, ys[i]!) <= tolerance) return true;
  }
  return false;
}

function frameEdgeAlong(
  frames: readonly CanvasFrame[],
  from: Point,
  to: Point,
  tolerance: number,
): string | null {
  if (from.x === to.x && from.y === to.y) return frameEdgeAt(frames, to, tolerance);
  const hitFrame = frames.findLast((frame) => {
    const clip = parentState(frames, frame).clip;
    const segment = clip && visibleSegment(from, to, clip);
    if (segment === null) return false;
    if (segmentNearFrameEdge(frame, segment?.[0] ?? from, segment?.[1] ?? to, tolerance)) return true;
    return isInsideBox(clip, to) && isOnFrameEdge(frame, to, tolerance);
  });
  return hitFrame?.id ?? null;
}
