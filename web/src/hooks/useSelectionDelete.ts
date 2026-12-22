import { useCallback, useEffect, useRef } from "react";
import type { ToastStore } from "../engine/toasts";
import type { Board } from "../types";
import { CARD_UNDO_MS } from "../useBoardState";
import type { BoardStateHandle } from "./boardStateHandle";
import { planSelectionDeletion } from "./selectionDeletion";
import type { SelectAllSnapshot, SelectionPicks } from "./selectionSnapshot";
import type { SelectionSetters } from "./useExclusiveSelection";

interface UseSelectionDeleteOptions {
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly toasts: ToastStore;
  readonly selectionRef: React.RefObject<SelectionPicks>;
  readonly selectAllRef: React.RefObject<SelectAllSnapshot | null>;
  readonly setEngaged: SelectionSetters["setEngaged"];
  readonly clearAllSelections: () => void;
}

export interface SelectionDelete {
  readonly deleteSelection: () => boolean;
  readonly undoCardDelete: () => boolean;
}

const deletedCardsText = (count: number): string =>
  count === 1 ? "Deleted 1 card" : `Deleted ${count} cards`;

export function useSelectionDelete(options: UseSelectionDeleteOptions): SelectionDelete {
  const { stateRef, toasts, selectionRef, selectAllRef, setEngaged, clearAllSelections } = options;

  const cardToastRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (cardToastRef.current !== null) toasts.dismiss(cardToastRef.current);
    },
    [toasts],
  );

  const cardDeleteRef = useRef<{ readonly present: Board; readonly committed: boolean } | null>(null);

  const undoCardDelete = useCallback((): boolean => {
    const boardState = stateRef.current;
    const record = cardDeleteRef.current;
    cardDeleteRef.current = null;
    const undoPairedCommit =
      record !== null && record.committed && boardState.present() === record.present;
    if (!boardState.restoreCards()) return false;
    if (undoPairedCommit) boardState.undo();
    if (cardToastRef.current !== null) toasts.dismiss(cardToastRef.current);
    cardToastRef.current = null;
    return true;
  }, [stateRef, toasts]);

  const deleteSelection = useCallback((): boolean => {
    const boardState = stateRef.current;
    const present = boardState.present();
    const { next, removedEdge, removedCardIds, resolvedNoteIds } = planSelectionDeletion(
      present,
      selectionRef.current,
      selectAllRef.current,
    );

    if (next === present && removedCardIds.size === 0) return false;
    if (next !== present) boardState.commitBoard(next);
    if (removedEdge) void boardState.client.patchIncomingEdges(removedEdge.to, next.edges);
    for (const id of resolvedNoteIds) {
      if (!id.startsWith("local-")) void boardState.client.resolveMark(id);
    }

    if (removedCardIds.size > 0) {
      boardState.deleteCardsLater(present, removedCardIds);
      cardDeleteRef.current = { present: boardState.present(), committed: next !== present };
      setEngaged((id) => (id !== null && removedCardIds.has(id) ? null : id));
      cardToastRef.current = toasts.show({
        text: deletedCardsText(removedCardIds.size),
        key: "card-delete",
        ms: CARD_UNDO_MS,
        action: { label: "Undo", run: undoCardDelete },
        onExpire: boardState.flushCardDeletes,
      });
    }

    clearAllSelections();
    return true;
  }, [clearAllSelections, stateRef, toasts, undoCardDelete]);

  return { deleteSelection, undoCardDelete };
}
