import type { Mark } from "../types";
import { MARK_TONES, type MarkTone } from "../../../src/domain/board-values";
import { safeStorage } from "./safeStorage";
import { noteKey } from "./notes";

export const isTone = (v: unknown): v is MarkTone => MARK_TONES.includes(v as MarkTone);

export const NOTE_TONE_KEY = "desk.note.tone";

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
  } catch {}
}

export const toneField = (tone: MarkTone | undefined): { tone?: MarkTone } => (tone && tone !== "default" ? { tone } : {});

export function toneNotes<B extends { readonly marks: readonly Mark[] }>(board: B, keys: ReadonlySet<string>, tone: MarkTone): B {
  let changed = false;
  const marks = board.marks.map((m) => {
    if (!m.note || m.status === "resolved" || !keys.has(noteKey(m)) || (m.note.tone ?? "default") === tone) return m;
    changed = true;
    return { ...m, note: { ...m.note, tone } };
  });
  return changed ? { ...board, marks } : board;
}

export function sharedNoteTone(marks: readonly Mark[], keys: ReadonlySet<string>): MarkTone | undefined {
  const tones = new Set(marks.flatMap((m) => (m.note && m.status !== "resolved" && keys.has(noteKey(m)) ? [m.note.tone ?? "default"] : [])));
  return tones.size === 1 ? [...tones][0] : undefined;
}
