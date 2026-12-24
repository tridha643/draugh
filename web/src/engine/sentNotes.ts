import type { Mark } from "../types";
import { safeStorage } from "./safeStorage";
import { isLocalNoteId, findNote } from "./notes";

export const sentTextsKey = (boardId: string): string => `desk.sent.${boardId}`;

export function loadSentTexts(boardId: string, storage: Pick<Storage, "getItem"> | null = safeStorage()): ReadonlyMap<string, string> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(sentTextsKey(boardId)) ?? "{}");
    const entries = parsed !== null && !Array.isArray(parsed) ? Object.entries(parsed ?? {}) : [];
    return new Map(entries.flatMap(([id, text]) => (isText(text) ? [[id, text] as const] : [])));
  } catch {
    return new Map();
  }
}

export function saveSentTexts(boardId: string, sent: ReadonlyMap<string, string>, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(sentTextsKey(boardId), JSON.stringify(Object.fromEntries(sent)));
  } catch {}
}

const isText = (v: unknown): v is string => typeof v === "string";

export type NoteSendState = "draft" | "sent" | "edited" | "answered";

export function noteSendState(mark: Pick<Mark, "submittedAt" | "note" | "status">, sentText: string | undefined): NoteSendState {
  if (!mark.submittedAt) return "draft";
  if (sentText === undefined) return "sent";
  if (sentText.trim() !== (mark.note?.text ?? "").trim()) return "edited";
  return mark.status === "addressed" ? "answered" : "sent";
}

export type SubmitScope = { readonly kind: "all" } | { readonly kind: "marks"; readonly ids: readonly string[] } | { readonly kind: "none" };

const isOpenHumanMark = (mark: Mark): boolean => mark.status !== "resolved" && mark.authorKind !== "agent";

export const isUnsentNote = (mark: Mark): boolean => !mark.submittedAt && isOpenHumanMark(mark);

export function submitScope(requested: readonly string[] | undefined, marks: readonly Mark[]): SubmitScope {
  if (requested === undefined) return { kind: "all" };
  const ids = new Set<string>();
  for (const key of requested) {
    const mark = findNote(marks, key);
    if (mark && isOpenHumanMark(mark) && !isLocalNoteId(mark.id)) ids.add(mark.id);
  }
  return ids.size > 0 ? { kind: "marks", ids: [...ids] } : { kind: "none" };
}
