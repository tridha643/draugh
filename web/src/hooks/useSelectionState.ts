import { changeStructure, editableInk, relinkCopies, type StructureAction } from "../engine/structure";
import { useCallback, useRef, useState } from "react";
import type { ArrowPrefs } from "../engine/arrowPrefs";
import { deleteFrame, renameFrame } from "../engine/canvasFrames";
import { openNoteBoxes, targetLookup } from "../engine/noteTargetBounds";
import { duplicateInkShapes } from "../engine/translateSelection";
import type { ToastStore } from "../engine/toasts";
import { NO_NOTES } from "./emptyCollections";
import { newId, newSeed } from "./newIds";
import type { SelectAllSnapshot, SelectionPicks } from "./selectionSnapshot";
import { visibleInk } from "./visibleInk";
import type { BoardStateHandle } from "./boardStateHandle";
import { useExclusiveSelection, type ExclusiveSelection, type SelectionSetters } from "./useExclusiveSelection";
import { useSelectionDelete, type SelectionDelete } from "./useSelectionDelete";
import { useSelectionEdits, type SelectionEdits } from "./useSelectionEdits";

export interface UseSelectionStateOptions {
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly toasts: ToastStore;
  readonly rememberArrow: (patch: ArrowPrefs) => void;
}

export interface SelectionController
  extends SelectionSetters, ExclusiveSelection, SelectionDelete, SelectionEdits {
  readonly selection: ReadonlySet<string>;
  readonly inkSelection: ReadonlySet<string>;
  readonly selectedNotes: ReadonlySet<string>;
  readonly selectedFrame: string | null;
  readonly editingFrame: string | null;
  readonly setEditingFrame: React.Dispatch<React.SetStateAction<string | null>>;
  readonly selectedEdge: string | null;
  readonly engaged: string | null;
  readonly inspectId: string | null;
  readonly focusMark: string | null;
  readonly setFocusMark: React.Dispatch<React.SetStateAction<string | null>>;
  readonly editingNote: string | null;
  readonly setEditingNote: React.Dispatch<React.SetStateAction<string | null>>;
  readonly selectionRef: React.RefObject<SelectionPicks>;
  readonly duplicateSelection: () => boolean;
  readonly onStructure: (action: StructureAction) => void;
  readonly selectAll: () => void;
  readonly onRenameFrame: (id: string, name: string) => void;
  readonly onDeleteFrame: (id: string) => void;
  readonly onCardEscape: (cardId: string) => void;
}

export function useSelectionState(options: UseSelectionStateOptions): SelectionController {
  const { stateRef, toasts, rememberArrow } = options;

  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [inkSelection, setInkSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedNotes, setSelectedNotes] = useState<ReadonlySet<string>>(NO_NOTES);
  const [selectedFrame, setSelectedFrame] = useState<string | null>(null);
  const [editingFrame, setEditingFrame] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [engaged, setEngaged] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [focusMark, setFocusMark] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<string | null>(null);

  const selectAllRef = useRef<SelectAllSnapshot | null>(null);
  const selectionRef = useRef({
    selection,
    inkSelection,
    selectedNotes,
    selectedFrame,
    selectedEdge,
    engaged,
    editingNote,
  });
  selectionRef.current = {
    selection,
    inkSelection,
    selectedNotes,
    selectedFrame,
    selectedEdge,
    engaged,
    editingNote,
  };

  const exclusiveSelection = useExclusiveSelection(
    {
      setSelection,
      setInkSelection,
      setSelectedNotes,
      setSelectedFrame,
      setSelectedEdge,
      setEngaged,
      setInspectId,
    },
    selectAllRef,
  );
  const selectionDelete = useSelectionDelete({
    stateRef,
    toasts,
    selectionRef,
    selectAllRef,
    setEngaged,
    clearAllSelections: exclusiveSelection.clearAllSelections,
  });
  const selectionEdits = useSelectionEdits(stateRef, selectionRef, rememberArrow);

  const onStructure = useCallback((action: StructureAction) => {
    const { inkSelection, selectedFrame } = selectionRef.current;
    const state = stateRef.current;
    const board = state.present();
    const next = changeStructure(board, inkSelection, selectedFrame, action, () => newId("group"));
    if (next !== board) state.commitBoard(next);
  }, [stateRef]);

  const duplicateSelection = useCallback((): boolean => {
    const inkIds = selectionRef.current.inkSelection;
    if (inkIds.size === 0) return false;
    const boardState = stateRef.current;
    const present = boardState.present();
    const selected = editableInk(present, inkIds);
    const duplicated = duplicateInkShapes(present.ink, selected, 16, () => newId("ink"), newSeed);
    if (duplicated.newIds.length === 0) return false;
    const ink = relinkCopies(duplicated.shapes, selected, duplicated.newIds, () => newId("group"));
    boardState.commitBoard({ ...present, ink });
    setSelection(new Set());
    setInkSelection(new Set(duplicated.newIds));
    return true;
  }, [stateRef]);

  const selectAll = useCallback(() => {
    const present = stateRef.current.present();
    const all: SelectAllSnapshot = {
      cards: new Set(present.cards.map((card) => card.id)),
      ink: editableInk(present, new Set(visibleInk(present).map((shape) => shape.id))),
      notes: new Set(openNoteBoxes(present.marks, targetLookup(present)).map((note) => note.key)),
    };
    selectAllRef.current = all;
    setSelection(all.cards);
    setInkSelection(all.ink);
    setSelectedNotes(all.notes);
    setSelectedFrame(null);
    setSelectedEdge(null);
  }, [stateRef]);

  const onRenameFrame = useCallback(
    (id: string, name: string) => {
      setEditingFrame(null);
      const boardState = stateRef.current;
      boardState.commitBoard(renameFrame(boardState.present(), id, name));
    },
    [stateRef],
  );

  const onDeleteFrame = useCallback(
    (id: string) => {
      setEditingFrame((current) => (current === id ? null : current));
      setSelectedFrame((current) => (current === id ? null : current));
      const boardState = stateRef.current;
      boardState.commitBoard(deleteFrame(boardState.present(), id));
    },
    [stateRef],
  );

  const onCardEscape = useCallback((cardId: string) => {
    if (selectionRef.current.engaged !== cardId) return;
    setEngaged(null);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.focus();
  }, []);

  return {
    selection,
    setSelection,
    inkSelection,
    setInkSelection,
    selectedNotes,
    setSelectedNotes,
    selectedFrame,
    setSelectedFrame,
    editingFrame,
    setEditingFrame,
    selectedEdge,
    setSelectedEdge,
    engaged,
    setEngaged,
    inspectId,
    setInspectId,
    focusMark,
    setFocusMark,
    editingNote,
    setEditingNote,
    selectionRef,
    ...exclusiveSelection,
    ...selectionDelete,
    ...selectionEdits,
    duplicateSelection,
    onStructure,
    selectAll,
    onRenameFrame,
    onDeleteFrame,
    onCardEscape,
  };
}
