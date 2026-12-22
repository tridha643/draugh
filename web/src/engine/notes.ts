import type { Board, InkShape, Mark, MarkTargetRef } from "../types";

export const isLocalNoteId = (id: string): boolean => id.startsWith("local-");

export const noteKey = (m: Pick<Mark, "id" | "clientKey">): string => m.clientKey ?? m.id;

export const findNote = <M extends Pick<Mark, "id" | "clientKey">>(marks: readonly M[], key: string): M | undefined =>
  marks.find((m) => noteKey(m) === key || m.id === key);

export const markRef = (mark: Pick<Mark, "cardId" | "targetRef">): MarkTargetRef | null =>
  mark.targetRef ?? (mark.cardId === null ? null : { kind: "card", id: mark.cardId });

const adopted = (server: Mark, local: Mark): Mark => ({
  ...server,
  status: local.status === "resolved" ? "resolved" : server.status,
  note: local.note ?? server.note,
  cardId: local.cardId,
  targetRef: local.targetRef,
  clientKey: local.clientKey ?? local.id,
});

export function adoptServerMark(board: Board, localId: string | null, shapeIds: ReadonlySet<string>, mark: Mark): Board {
  const known = board.marks.some((m) => m.id === mark.id);
  const localMark = localId ? board.marks.find((m) => m.id === localId) : undefined;
  let marks = board.marks;
  if (known) {
    if (localId && localMark) {
      marks = board.marks.filter((m) => m.id !== localId).map((m) => (m.id === mark.id ? adopted(m, localMark) : m));
    } else if (localId) {
      const filtered = board.marks.filter((m) => m.id !== localId);
      if (filtered.length !== board.marks.length) marks = filtered;
    }
  } else if (localId) {
    if (localMark) marks = board.marks.map((m) => (m.id === localId ? adopted(mark, m) : m));
  } else {
    marks = [...board.marks, mark];
  }
  let ink: InkShape[] | null = null;
  if (shapeIds.size > 0 || localId !== null) {
    for (let i = 0; i < board.ink.length; i++) {
      const s = board.ink[i]!;
      if ((shapeIds.has(s.id) || (localId && s.markId === localId)) && s.markId !== mark.id) {
        if (!ink) ink = board.ink.slice(0, i);
        ink.push({ ...s, markId: mark.id });
      } else if (ink) {
        ink.push(s);
      }
    }
  }
  if (marks === board.marks && ink === null) return board;
  return { ...board, marks, ink: ink ?? board.ink };
}

export function keepLocalNotes<B extends { readonly marks: readonly Mark[] }>(before: B, after: B, pending: ReadonlySet<string>): B {
  if (pending.size === 0 || before.marks === after.marks) return after;
  const local = new Map(before.marks.flatMap((m) => (pending.has(m.id) && m.note ? [[m.id, m] as const] : [])));
  let changed = false;
  const marks = after.marks.map((m) => {
    const mine = local.get(m.id);
    if (!mine || m.note === mine.note) return m;
    changed = true;
    return { ...m, note: mine.note, cardId: mine.cardId, targetRef: mine.targetRef };
  });
  return changed ? { ...after, marks } : after;
}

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
