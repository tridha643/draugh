import { deleteFrame } from "../engine/canvasFrames";
import { deleteInk } from "../engine/eraseInk";
import { noteKey, resolveNotes } from "../engine/notes";
import { resolveBindings } from "../engine/followBindings";
import type { Board, Edge } from "../types";
import type { SelectAllSnapshot, SelectionPicks } from "./selectionSnapshot";

export interface SelectionDeletion {
  readonly next: Board;
  readonly removedEdge: Edge | undefined;
  readonly removedCardIds: ReadonlySet<string>;
  readonly resolvedNoteIds: readonly string[];
}

const holdsSelectAll = (picks: SelectionPicks, all: SelectAllSnapshot | null): boolean =>
  all !== null &&
  all.cards === picks.selection &&
  all.ink === picks.inkSelection &&
  all.notes === picks.selectedNotes;

function pickedFrameIds(present: Board, picks: SelectionPicks, all: SelectAllSnapshot | null): string[] {
  if (holdsSelectAll(picks, all)) return present.frames.map((frame) => frame.id);
  return picks.selectedFrame ? [picks.selectedFrame] : [];
}

function unbindCards(board: Board, removedCardIds: ReadonlySet<string>): Board {
  if (removedCardIds.size === 0) return board;
  const unbound = resolveBindings({
    ...board,
    cards: board.cards.filter((card) => !removedCardIds.has(card.id)),
  });
  return unbound.ink !== board.ink ? { ...board, ink: unbound.ink } : board;
}

export function planSelectionDeletion(
  present: Board,
  picks: SelectionPicks,
  all: SelectAllSnapshot | null,
): SelectionDeletion {
  const { selection: cardIds, inkSelection: inkIds, selectedEdge: edgeId, selectedNotes: noteKeys } = picks;
  const resolvedNoteIds = present.marks
    .filter((mark) => mark.status !== "resolved" && noteKeys.has(noteKey(mark)))
    .map((mark) => mark.id);

  let next = resolveNotes(
    pickedFrameIds(present, picks, all).reduce((board, id) => deleteFrame(board, id), present),
    noteKeys,
  );
  if (inkIds.size > 0) next = deleteInk(next, inkIds);
  const removedEdge = edgeId ? present.edges.find((edge) => edge.id === edgeId) : undefined;
  if (removedEdge) {
    next = { ...next, edges: next.edges.filter((edge) => edge.id !== removedEdge.id) };
  }

  const removedCardIds = new Set(
    [...cardIds].filter((id) => present.cards.some((card) => card.id === id)),
  );
  return { next: unbindCards(next, removedCardIds), removedEdge, removedCardIds, resolvedNoteIds };
}
