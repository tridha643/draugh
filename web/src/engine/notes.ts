import type { Bounds, Frame, Mark, MarkElement, MarkNoteData, MarkTone, Point } from "../types";
import { MARK_TONES } from "../types";
import { noteAnchor, noteLeader } from "./bindings";
import { intersects, pointInPolygon } from "./interaction";

/** Sticky-note width in world units; Tab spawns the next note one width + `NOTE_GAP` to the right. */
export const NOTE_W = 208;
export const NOTE_GAP = 16;
/** Height of a one-line sticky note; the footprint a fresh note claims when it looks for a free spot. */
export const NOTE_H = 72;
/** How far down a new note may be nudged before it gives up and lands where it was aimed. */
const NUDGE_STEPS = 24;
/** Leader lands on the note header's vertical center. */
const LEADER_DROP = 14;
/** Notes from the legacy `MarkDraft` path carry an empty target box; they sit just right of the card. */
const LEGACY_DX = 32;

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

export const isTone = (v: unknown): v is MarkTone => MARK_TONES.includes(v as MarkTone);

/** `localStorage` key of the paper tone new sticky notes start with. */
export const NOTE_TONE_KEY = "desk.note.tone";

/** The remembered default sticky-note tone; `default` when unset, unknown, or storage is blocked. */
export function loadNoteTone(storage: Pick<Storage, "getItem"> | null = safeStorage()): MarkTone {
  try {
    const v = storage?.getItem(NOTE_TONE_KEY);
    return isTone(v) ? v : "default";
  } catch {
    return "default";
  }
}

export function saveNoteTone(tone: MarkTone, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(NOTE_TONE_KEY, tone);
  } catch {
    /* private mode: the tone just won't persist */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** What a key does inside a sticky note: Enter commits (Shift+Enter is a newline), Tab commits and spawns the next note, Escape leaves. */
export function noteKeyAction(e: { readonly key: string; readonly shiftKey: boolean; readonly isComposing?: boolean }): "commit" | "tab" | null {
  if (e.isComposing) return null;
  if (e.key === "Tab" && !e.shiftKey) return "tab";
  if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) return "commit";
  return null;
}

/** `tone` field for a fresh note: absent for the default paper, so old boards and new ones read the same. */
export const toneField = (tone: MarkTone | undefined): { tone?: MarkTone } => (tone && tone !== "default" ? { tone } : {});

/** Stable identity of a note: its pre-POST local id survives the server id swap as `clientKey`. */
export const noteKey = (m: Pick<Mark, "id" | "clientKey">): string => m.clientKey ?? m.id;

/** The current mark behind a stable note key (or a plain id). */
export const findNote = <M extends Pick<Mark, "id" | "clientKey">>(marks: readonly M[], key: string): M | undefined =>
  marks.find((m) => noteKey(m) === key || m.id === key);

/** World top-left of a note: free-floating notes store their world position, card notes ride their card. */
export function notePosition(mark: Pick<Mark, "cardId" | "note">, frames: ReadonlyMap<string, Frame>): Point | null {
  if (!mark.note) return null;
  if (mark.cardId === null) return { x: mark.note.dx, y: mark.note.dy };
  const frame = frames.get(mark.cardId);
  return frame ? noteAnchor(frame, mark.note) : null;
}

/** World box of every open sticky note, keyed by its stable `noteKey`. */
export function openNoteBoxes(marks: readonly Mark[], frames: ReadonlyMap<string, Frame>): { readonly key: string; readonly box: Bounds }[] {
  return marks.flatMap((m) => {
    const at = m.status === "resolved" ? null : notePosition(m, frames);
    return at ? [{ key: noteKey(m), box: { ...at, ...noteSizeOf(m.note) } }] : [];
  });
}

/** Keys of the open notes a marquee rect touches. */
export const notesInRect = (marks: readonly Mark[], frames: ReadonlyMap<string, Frame>, rect: Bounds): string[] =>
  openNoteBoxes(marks, frames).flatMap((n) => (intersects(n.box, rect) ? [n.key] : []));

/** Keys of the open notes whose center falls inside a lasso polygon. */
export function notesInLasso(marks: readonly Mark[], frames: ReadonlyMap<string, Frame>, poly: readonly Point[]): string[] {
  if (poly.length < 3) return [];
  return openNoteBoxes(marks, frames).flatMap((n) => (pointInPolygon({ x: n.box.x + n.box.w / 2, y: n.box.y + n.box.h / 2 }, poly) ? [n.key] : []));
}

/** Marks a set of notes resolved, so batch delete is one undoable commit; `board` itself when none match. */
export function resolveNotes<B extends { readonly marks: readonly Mark[] }>(board: B, keys: ReadonlySet<string>): B {
  if (keys.size === 0) return board;
  let changed = false;
  const marks = board.marks.map((m) => {
    if (m.status === "resolved" || !keys.has(noteKey(m))) return m;
    changed = true;
    return { ...m, status: "resolved" as const };
  });
  return changed ? { ...board, marks } : board;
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

/** Drag-to-resize bounds in world units; the server's `NoteSize` schema enforces the same box. */
export const NOTE_MIN = { w: 140, h: 64 } as const;
export const NOTE_MAX = { w: 720, h: 900 } as const;

export interface NoteSize {
  readonly w: number;
  readonly h: number;
}

/** Which edge a resize handle drags: right, bottom, or the bottom-right corner. */
export type NoteResizeEdge = "e" | "s" | "se";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Rounded to whole world units and held inside `NOTE_MIN`..`NOTE_MAX`. */
export const clampNoteSize = (size: NoteSize): NoteSize => ({
  w: Math.round(clamp(size.w, NOTE_MIN.w, NOTE_MAX.w)),
  h: Math.round(clamp(size.h, NOTE_MIN.h, NOTE_MAX.h)),
});

/** Size after dragging `edge` by a world-space delta from `start`; the `e` handle keeps height, `s` keeps width. */
export function resizeNote(start: NoteSize, edge: NoteResizeEdge, delta: Point): NoteSize {
  const w = edge === "s" ? start.w : start.w + delta.x;
  const h = edge === "e" ? start.h : start.h + delta.y;
  return clampNoteSize({ w, h });
}

/** Footprint of a note: its manual size, else the default width and one-line height. */
export const noteSizeOf = (note: Pick<MarkNoteData, "w" | "h"> | undefined): NoteSize => ({ w: note?.w ?? NOTE_W, h: note?.h ?? NOTE_H });

/** `w` / `h` fields for a note: present only after a manual resize. */
export const noteSizeField = (size: NoteSize | null): { w?: number; h?: number } => (size ? { w: size.w, h: size.h } : {});

/** Wire form of a note's manual size (`noteSize`), or `null` when it has none. */
export const noteSizeWire = (note: Pick<MarkNoteData, "w" | "h">): NoteSize | null =>
  note.w === undefined || note.h === undefined ? null : { w: note.w, h: note.h };

/** Where Tab drops the next sticky note: aligned to the top edge, `NOTE_GAP` right of this one (`width` wide). */
export const nextNotePosition = (at: Point, width: number = NOTE_W): Point => ({ x: at.x + width + NOTE_GAP, y: at.y });

const noteBox = (at: Point): Bounds => ({ x: at.x, y: at.y, w: NOTE_W, h: NOTE_H });
const touches = (a: Bounds, b: Bounds): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const isClear = (at: Point, taken: readonly Bounds[]): boolean => !taken.some((t) => touches(noteBox(at), t));

/** `at`, or the first spot straight below it (one note + `NOTE_GAP` per step) where a new note covers nothing in `taken`. */
export function clearNoteSpot(at: Point, taken: readonly Bounds[]): Point {
  for (let i = 0; i <= NUDGE_STEPS; i++) {
    const spot = { x: at.x, y: at.y + i * (NOTE_H + NOTE_GAP) };
    if (isClear(spot, taken)) return spot;
  }
  return at;
}

/**
 * Where Tab drops the next note: right of the current one when that slot is free, else in the first free
 * spot below it. `height` is the current note's real height, which grows with its text; `width` is its
 * manual width, so a widened note never gets overlapped.
 */
export function tabNoteSpot(at: Point, height: number, taken: readonly Bounds[], width: number = NOTE_W): Point {
  const right = nextNotePosition(at, width);
  return isClear(right, taken) ? right : clearNoteSpot({ x: at.x, y: at.y + Math.max(NOTE_H, height) + NOTE_GAP }, taken);
}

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
