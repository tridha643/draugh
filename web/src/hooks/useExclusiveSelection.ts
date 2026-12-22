import { useCallback } from "react";
import { NO_NOTES } from "./emptyCollections";
import type { SelectAllSnapshot, SelectionSnapshot } from "./selectionSnapshot";

export interface SelectionSetters {
  readonly setSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly setInkSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly setSelectedNotes: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly setSelectedFrame: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setSelectedEdge: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setEngaged: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setInspectId: React.Dispatch<React.SetStateAction<string | null>>;
}

export interface ExclusiveSelection {
  readonly clearAllSelections: (options?: { readonly includeEngaged?: boolean }) => void;
  readonly selectOnlyCard: (cardId: string) => void;
  readonly selectOnlyFrame: (frameId: string) => void;
  readonly selectOnlyNote: (key: string) => void;
  readonly selectOnlyEdge: (edgeId: string) => void;
  readonly restoreSelectionSnapshot: (snapshot: SelectionSnapshot) => void;
}

export function useExclusiveSelection(
  setters: SelectionSetters,
  selectAllRef: React.RefObject<SelectAllSnapshot | null>,
): ExclusiveSelection {
  const {
    setSelection,
    setInkSelection,
    setSelectedNotes,
    setSelectedFrame,
    setSelectedEdge,
    setEngaged,
    setInspectId,
  } = setters;

  const clearAllSelections = useCallback(
    (clearOptions?: { readonly includeEngaged?: boolean }) => {
      selectAllRef.current = null;
      setSelection(new Set());
      setInkSelection(new Set());
      setSelectedNotes(NO_NOTES);
      setSelectedFrame(null);
      setSelectedEdge(null);
      if (clearOptions?.includeEngaged) {
        setEngaged(null);
        setInspectId(null);
      }
    },
    [],
  );

  const selectOnlyCard = useCallback((cardId: string) => {
    selectAllRef.current = null;
    setEngaged(null);
    setInspectId(null);
    setSelectedNotes(NO_NOTES);
    setInkSelection(new Set());
    setSelectedFrame(null);
    setSelectedEdge(null);
    setSelection(new Set([cardId]));
  }, []);

  const selectOnlyFrame = useCallback((frameId: string) => {
    selectAllRef.current = null;
    setEngaged(null);
    setInspectId(null);
    setSelectedFrame(frameId);
    setSelectedEdge(null);
    setSelectedNotes(NO_NOTES);
    setSelection((previous) => (previous.size > 0 ? new Set() : previous));
    setInkSelection((previous) => (previous.size > 0 ? new Set() : previous));
  }, []);

  const selectOnlyNote = useCallback((key: string) => {
    selectAllRef.current = null;
    setSelectedNotes(new Set([key]));
    setSelectedFrame(null);
    setSelectedEdge(null);
    setSelection(new Set());
    setInkSelection(new Set());
  }, []);

  const selectOnlyEdge = useCallback((edgeId: string) => {
    selectAllRef.current = null;
    setSelectedEdge(edgeId);
    setSelectedFrame(null);
    setSelectedNotes(NO_NOTES);
    setSelection((previous) => (previous.size > 0 ? new Set() : previous));
    setInkSelection((previous) => (previous.size > 0 ? new Set() : previous));
  }, []);

  const restoreSelectionSnapshot = useCallback((snapshot: SelectionSnapshot) => {
    setSelection(snapshot.cards);
    setInkSelection(snapshot.ink);
    setSelectedNotes(snapshot.notes);
    setSelectedFrame(snapshot.frame);
    setSelectedEdge(snapshot.edge);
  }, []);

  return {
    clearAllSelections,
    selectOnlyCard,
    selectOnlyFrame,
    selectOnlyNote,
    selectOnlyEdge,
    restoreSelectionSnapshot,
  };
}
