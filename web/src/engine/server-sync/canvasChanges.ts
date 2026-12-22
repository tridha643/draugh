import { sameCanvasFrame, sameInkShape } from "./inkEquality";
import { sameList } from "./valueEquality";
import { toCanvasFrame, toInkShape } from "./inkDecode";
import type { Board } from "../../types";

export function canvasKey(board: Pick<Board, "ink" | "frames">): string {
  return JSON.stringify([board.ink.map(toInkShape), board.frames.map(toCanvasFrame)]);
}

export type Canvas = Pick<Board, "ink" | "frames">;

export function sameCanvas(left: Canvas, right: Canvas): boolean {
  return sameList(left.ink, right.ink, sameInkShape) && sameList(left.frames, right.frames, sameCanvasFrame);
}

const changedItems = <T extends { readonly id: string }>(
  base: readonly T[],
  latest: readonly T[],
  resend: ReadonlySet<string>,
  isSame: (left: T, right: T) => boolean,
): readonly T[] => {
  const known = new Map(base.map((item) => [item.id, item]));
  return latest.filter((item) => {
    const was = known.get(item.id);
    if (!was || resend.has(item.id)) return true;
    return was !== item && !isSame(was, item);
  });
};

const removedIds = (base: readonly { readonly id: string }[], latest: readonly { readonly id: string }[], resend: ReadonlySet<string>): string[] => {
  const kept = new Set(latest.map((item) => item.id));
  return [...new Set([...base.map((item) => item.id), ...resend])].filter((id) => !kept.has(id));
};

export function canvasChanges(base: Canvas, latest: Canvas, resend: ReadonlySet<string>) {
  const changes = {
    upsertShapes: changedItems(base.ink, latest.ink, resend, sameInkShape),
    upsertFrames: changedItems(base.frames, latest.frames, resend, sameCanvasFrame),
    deleteShapeIds: removedIds(base.ink, latest.ink, resend),
    deleteFrameIds: removedIds(base.frames, latest.frames, resend),
  };
  if (Object.values(changes).every((items) => items.length === 0)) return null;
  const had = new Set([...base.ink, ...base.frames].map((item) => item.id));
  const restacked = [latest.ink, latest.frames].some((items) => {
    const firstNew = items.findIndex((item) => !had.has(item.id));
    return firstNew >= 0 && items.slice(firstNew).some((item) => had.has(item.id));
  });
  return restacked ? { ...changes, order: [...latest.frames, ...latest.ink].map((item) => item.id) } : changes;
}
