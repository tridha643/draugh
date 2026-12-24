import type { Frame, Mark, MarkNoteData } from "../types";
import type { Point, Bounds } from "../../../src/domain/geo";
import { NOTE_BOX, NOTE_SIZE_BOUNDS } from "../../../src/domain/board-values";
import { lineEndpoints } from "./lineHandles";
import type { RigLineShape } from "./rigShapes";

export function noteAnchor(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): Point {
  return { x: frame.x + frame.w + note.dx, y: frame.y + note.dy };
}

export const NOTE_W = NOTE_BOX.w;
const REPLIED_NOTE_W = 340;
export const NOTE_GAP = 16;
export const NOTE_H = NOTE_BOX.h;
const NUDGE_STEPS = 24;
export const LEADER_DROP = 14;

export function noteOffsetAt(box: Bounds | null, p: Point): { dx: number; dy: number } {
  return box ? { dx: p.x - (box.x + box.w), dy: p.y - box.y } : { dx: p.x, dy: p.y };
}

export function arrowNoteSpot(arrow: RigLineShape, taken: readonly Bounds[], gap = 24): Point {
  const { start, end } = lineEndpoints(arrow);
  const vx = end.x - start.x;
  const vy = end.y - start.y;
  let raw: Point;
  if (Math.abs(vx) >= Math.abs(vy) * 0.5) {
    raw = vx < 0 ? { x: end.x - NOTE_W - gap, y: end.y - LEADER_DROP } : { x: end.x + gap, y: end.y - LEADER_DROP };
  } else {
    raw = vy < 0 ? { x: end.x - NOTE_W / 2, y: end.y - NOTE_H - gap } : { x: end.x - NOTE_W / 2, y: end.y + gap };
  }
  return clearNoteSpot(raw, taken);
}

export const NOTE_MIN = { w: NOTE_SIZE_BOUNDS.w.minimum, h: NOTE_SIZE_BOUNDS.h.minimum } as const;
export const NOTE_MAX = { w: NOTE_SIZE_BOUNDS.w.maximum, h: NOTE_SIZE_BOUNDS.h.maximum } as const;

export interface NoteSize {
  readonly w: number;
  readonly h: number;
}

export type NoteResizeEdge = "e" | "s" | "se";

export const clampBetween = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export const clampNoteSize = (size: NoteSize): NoteSize => ({
  w: Math.round(clampBetween(size.w, NOTE_MIN.w, NOTE_MAX.w)),
  h: Math.round(clampBetween(size.h, NOTE_MIN.h, NOTE_MAX.h)),
});

export function resizeNote(start: NoteSize, edge: NoteResizeEdge, delta: Point): NoteSize {
  const w = edge === "s" ? start.w : start.w + delta.x;
  const h = edge === "e" ? start.h : start.h + delta.y;
  return clampNoteSize({ w, h });
}

// why: a note with replies grows to fit them, so a height saved by an earlier resize would only leave a gap.
export const noteSizeOf = ({ note, replies }: { readonly note?: Pick<MarkNoteData, "w" | "h">; readonly replies?: Mark["replies"] }): NoteSize =>
  replies ? { w: note?.w ?? REPLIED_NOTE_W, h: NOTE_H } : { w: note?.w ?? NOTE_W, h: note?.h ?? NOTE_H };

export const nextNotePosition = (at: Point, width: number = NOTE_W): Point => ({ x: at.x + width + NOTE_GAP, y: at.y });

const noteBox = (at: Point): Bounds => ({ x: at.x, y: at.y, w: NOTE_W, h: NOTE_H });
const touches = (a: Bounds, b: Bounds): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const isClear = (at: Point, taken: readonly Bounds[]): boolean => !taken.some((t) => touches(noteBox(at), t));

export function clearNoteSpot(at: Point, taken: readonly Bounds[]): Point {
  for (let i = 0; i <= NUDGE_STEPS; i++) {
    const spot = { x: at.x, y: at.y + i * (NOTE_H + NOTE_GAP) };
    if (isClear(spot, taken)) return spot;
  }
  return at;
}

export function tabNoteSpot(at: Point, height: number, taken: readonly Bounds[], width: number = NOTE_W): Point {
  const right = nextNotePosition(at, width);
  return isClear(right, taken) ? right : clearNoteSpot({ x: at.x, y: at.y + Math.max(NOTE_H, height) + NOTE_GAP }, taken);
}
