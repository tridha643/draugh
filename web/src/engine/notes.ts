import type { Frame, Mark, MarkElement, MarkNoteData, MarkTone, Point } from "../types";
import { MARK_TONES } from "../types";
import { noteAnchor, noteLeader } from "./bindings";

/** Sticky-note width in world units; Tab spawns the next note one width + `NOTE_GAP` to the right. */
export const NOTE_W = 208;
export const NOTE_GAP = 16;
/** Leader lands on the note header's vertical center. */
const LEADER_DROP = 14;
/** Notes from the legacy `MarkDraft` path carry an empty target box; they sit just right of the card. */
const LEGACY_DX = 32;

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

export const isTone = (v: unknown): v is MarkTone => MARK_TONES.includes(v as MarkTone);

/** World top-left of a note: free-floating notes store their world position, card notes ride their card. */
export function notePosition(mark: Pick<Mark, "cardId" | "note">, frames: ReadonlyMap<string, Frame>): Point | null {
  if (!mark.note) return null;
  if (mark.cardId === null) return { x: mark.note.dx, y: mark.note.dy };
  const frame = frames.get(mark.cardId);
  return frame ? noteAnchor(frame, mark.note) : null;
}

/** `dx`/`dy` that put a note at world point `p`: card-relative when anchored, absolute when free. */
export function noteOffsetAt(frame: Frame | null, p: Point): { dx: number; dy: number } {
  return frame ? { dx: p.x - (frame.x + frame.w), dy: p.y - frame.y } : { dx: p.x, dy: p.y };
}

/** Soft S-curve leader from the card edge to the note header. */
export function leaderPath(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): string {
  const { from, to } = noteLeader(frame, note);
  const end = { x: to.x, y: to.y + LEADER_DROP };
  const mx = (from.x + end.x) / 2;
  return `M ${fmt(from.x)} ${fmt(from.y)} C ${fmt(mx)} ${fmt(from.y)}, ${fmt(mx)} ${fmt(end.y)}, ${fmt(end.x)} ${fmt(end.y)}`;
}

/** Where Tab drops the next sticky note: aligned to the top edge, `NOTE_GAP` right of this one. */
export const nextNotePosition = (at: Point): Point => ({ x: at.x + NOTE_W + NOTE_GAP, y: at.y });

export interface NoteWireTarget {
  readonly cardId: string | null;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly element?: MarkElement;
}

/**
 * `anchor` + `target` for `POST /v1/marks` / `PATCH /v1/marks/:id`. Card notes send the card frame as the target box,
 * so `noteOffsetFromWire` recovers the card-relative offset after a reload.
 */
export function noteWire(mark: Pick<Mark, "cardId" | "note" | "element">, frame: Frame | null): { anchor: Point; target: NoteWireTarget } {
  const note = mark.note ?? { dx: 0, dy: 0 };
  if (mark.cardId !== null && frame) {
    const element = mark.element ? { element: mark.element } : {};
    return { anchor: noteAnchor(frame, note), target: { cardId: mark.cardId, x: frame.x, y: frame.y, w: frame.w, h: frame.h, ...element } };
  }
  const anchor = { x: note.dx, y: note.dy };
  return { anchor, target: { cardId: null, ...anchor, w: 0, h: 0 } };
}

/** Inverse of `noteWire`: the client-side `dx`/`dy` for a server mark's `anchor` + `target`. */
export function noteOffsetFromWire(cardId: string | null, anchor: Point, target: Omit<NoteWireTarget, "cardId">): { dx: number; dy: number } {
  if (cardId === null) return { dx: anchor.x, dy: anchor.y };
  if (target.w === 0 && target.h === 0) return { dx: LEGACY_DX, dy: 0 };
  return { dx: anchor.x - (target.x + target.w), dy: anchor.y - target.y };
}

/** `<button.btn-primary>` from a picked selector's last step, without `:nth-of-type` or CSS escapes. */
export function elementBadge(selector: string): string {
  const last = selector.split(">").at(-1)?.trim() ?? selector;
  return `<${last.replace(/:nth-of-type\(\d+\)/g, "").replace(/\\(.)/g, "$1")}>`;
}
