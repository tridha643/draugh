import { changeStructure, editableInk, relinkCopies, type StructureAction } from "../engine/structure";
import { useCallback, useEffect, useRef, useState } from "react";
import { edgeLookFromPrefs, type ArrowPrefs } from "../engine/arrowPrefs";
import { deleteFrame, deleteInk, renameFrame } from "../engine/interaction";
import { noteKey, openNoteBoxes, resolveNotes, targetLookup } from "../engine/notes";
import {
  alignSelection,
  distributeSelection,
  duplicateInkShapes,
  nudgeSelection,
  reorderInkShapes,
  type AlignMode,
  type DistributeAxis,
  type ReorderDirection,
} from "../engine/rigging";
import { isLineShape, restyleShape, setLineRouting, type RigStylePatch } from "../engine/riggingGeometry";
import { resolveBindings } from "../engine/snap";
import type { ToastStore } from "../engine/toasts";
import type { ArrowStyle, Board, Edge } from "../types";
import type { LineRouting } from "../../../src/domain/board-values";
import { CARD_UNDO_MS, type useBoardState } from "../useBoardState";
import {
  newId,
  newSeed,
  NO_NOTES,
  patchEdge,
  visibleInk,
  withRig,
  type SelectAllSnapshot,
  type SelectionSnapshot,
} from "./canvasHelpers";

type BoardStateHandle = ReturnType<typeof useBoardState>;

export interface UseSelectionStateOptions {
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly toasts: ToastStore;
  readonly rememberArrow: (patch: ArrowPrefs) => void;
}

export interface SelectionController {
  readonly selection: ReadonlySet<string>;
  readonly setSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly inkSelection: ReadonlySet<string>;
  readonly setInkSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly selectedNotes: ReadonlySet<string>;
  readonly setSelectedNotes: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly selectedFrame: string | null;
  readonly setSelectedFrame: React.Dispatch<React.SetStateAction<string | null>>;
  readonly editingFrame: string | null;
  readonly setEditingFrame: React.Dispatch<React.SetStateAction<string | null>>;
  readonly selectedEdge: string | null;
  readonly setSelectedEdge: React.Dispatch<React.SetStateAction<string | null>>;
  readonly engaged: string | null;
  readonly setEngaged: React.Dispatch<React.SetStateAction<string | null>>;
  readonly inspectId: string | null;
  readonly setInspectId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly focusMark: string | null;
  readonly setFocusMark: React.Dispatch<React.SetStateAction<string | null>>;
  readonly editingNote: string | null;
  readonly setEditingNote: React.Dispatch<React.SetStateAction<string | null>>;
  readonly selectionRef: React.RefObject<{
    readonly selection: ReadonlySet<string>;
    readonly inkSelection: ReadonlySet<string>;
    readonly selectedNotes: ReadonlySet<string>;
    readonly selectedFrame: string | null;
    readonly selectedEdge: string | null;
    readonly engaged: string | null;
    readonly editingNote: string | null;
  }>;
  readonly clearAllSelections: (options?: { readonly includeEngaged?: boolean }) => void;
  readonly selectOnlyCard: (cardId: string) => void;
  readonly selectOnlyFrame: (frameId: string) => void;
  readonly selectOnlyNote: (key: string) => void;
  readonly selectOnlyEdge: (edgeId: string) => void;
  readonly restoreSelectionSnapshot: (snapshot: SelectionSnapshot) => void;
  readonly deleteSelection: () => boolean;
  readonly undoCardDelete: () => boolean;
  readonly onStyle: (patch: RigStylePatch) => void;
  readonly onAlign: (mode: AlignMode) => void;
  readonly onDistribute: (axis: DistributeAxis) => void;
  readonly onReorder: (direction: ReorderDirection) => void;
  readonly onRouting: (routing: LineRouting) => void;
  readonly onArrowStyle: (strokeStyle: ArrowStyle) => void;
  readonly commitEdge: (next: Board, edgeId: string) => void;
  readonly onEdgeLook: (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => void;
  readonly nudge: (dx: number, dy: number) => void;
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
  /** Stable `noteKey`s of the selected sticky notes, so the selection survives each note's local → server id swap. */
  const [selectedNotes, setSelectedNotes] = useState<ReadonlySet<string>>(NO_NOTES);
  const [selectedFrame, setSelectedFrame] = useState<string | null>(null);
  const [editingFrame, setEditingFrame] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [engaged, setEngaged] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [focusMark, setFocusMark] = useState<string | null>(null);
  /** Stable `noteKey` of the sticky note whose text has the caret, so it can be recolored without ending the edit. */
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

  /** The card-delete Undo toast, while it is offered. */
  const cardToastRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (cardToastRef.current !== null) toasts.dismiss(cardToastRef.current);
    },
    [toasts],
  );

  /** The board right after the last card delete, and whether that delete also committed (ink, edges, loosened arrows). */
  const cardDeleteRef = useRef<{ readonly present: Board; readonly committed: boolean } | null>(null);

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

  /** Undo for a card delete still inside its window (toast button or ⌘Z); false when there is none. */
  const undoCardDelete = useCallback((): boolean => {
    const boardState = stateRef.current;
    const record = cardDeleteRef.current;
    cardDeleteRef.current = null;
    // Nothing else has touched the board since: the same undo also takes back what was deleted alongside the cards.
    const undoPairedCommit =
      record !== null && record.committed && boardState.present() === record.present;
    if (!boardState.restoreCards()) return false;
    if (undoPairedCommit) boardState.undo();
    if (cardToastRef.current !== null) toasts.dismiss(cardToastRef.current);
    cardToastRef.current = null;
    return true;
  }, [stateRef, toasts]);

  /**
   * Deletes everything selected at once: ink, frames and edges are undoable (⌘Z); sticky notes resolve on the
   * server (there is no mark delete); cards leave the board at once and can be brought back for `CARD_UNDO_MS`,
   * after which `DELETE /v1/cards/:id` goes out. Right after ⌘A, every frame goes too.
   */
  const deleteSelection = useCallback((): boolean => {
    const {
      selection: cardIds,
      selectedFrame: frameId,
      inkSelection: inkIds,
      selectedEdge: edgeId,
      selectedNotes: noteKeys,
    } = selectionRef.current;
    const boardState = stateRef.current;
    const present = boardState.present();
    const snapshot = selectAllRef.current;
    const isSelectAll =
      snapshot !== null &&
      snapshot.cards === cardIds &&
      snapshot.ink === inkIds &&
      snapshot.notes === noteKeys;
    const frameIds = isSelectAll ? present.frames.map((frame) => frame.id) : frameId ? [frameId] : [];
    const resolvedNoteIds = present.marks
      .filter((mark) => mark.status !== "resolved" && noteKeys.has(noteKey(mark)))
      .map((mark) => mark.id);

    let next = resolveNotes(
      frameIds.reduce((board, id) => deleteFrame(board, id), present),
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
    // Arrows glued to a deleted card stay; only their binding goes (frames and shapes unbind on commit).
    if (removedCardIds.size > 0) {
      const unbound = resolveBindings({
        ...next,
        cards: next.cards.filter((card) => !removedCardIds.has(card.id)),
      });
      if (unbound.ink !== next.ink) next = { ...next, ink: unbound.ink };
    }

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
        text:
          removedCardIds.size === 1 ? "Deleted 1 card" : `Deleted ${removedCardIds.size} cards`,
        key: "card-delete",
        ms: CARD_UNDO_MS,
        action: { label: "Undo", run: undoCardDelete },
        onExpire: boardState.flushCardDeletes,
      });
    }

    clearAllSelections();
    return true;
  }, [clearAllSelections, stateRef, toasts, undoCardDelete]);

  /** Applies a rig transform to the present board over the current selection and commits it. */
  const commitRig = useCallback(
    (
      transform: (
        board: Board,
        cardIds: ReadonlySet<string>,
        inkIds: ReadonlySet<string>,
      ) => Board,
    ) => {
      const { selection: cardIds, inkSelection: inkIds } = selectionRef.current;
      const boardState = stateRef.current;
      const present = boardState.present();
      const editable = editableInk(present, inkIds);
      if (!editable.size && !cardIds.size) return;
      const next = transform(present, cardIds, editable);
      if (next !== present) boardState.commitBoard(next);
    },
    [stateRef],
  );

  const onStyle = useCallback(
    (patch: RigStylePatch) =>
      commitRig((board, _cardIds, inkIds) => ({
        ...board,
        ink: board.ink.map((shape) => (inkIds.has(shape.id) ? restyleShape(shape, patch) : shape)),
      })),
    [commitRig],
  );

  const onAlign = useCallback(
    (mode: AlignMode) =>
      commitRig((board, cardIds, inkIds) =>
        withRig(board, alignSelection(board.cards, board.ink, cardIds, inkIds, mode)),
      ),
    [commitRig],
  );

  const onDistribute = useCallback(
    (axis: DistributeAxis) =>
      commitRig((board, cardIds, inkIds) =>
        withRig(board, distributeSelection(board.cards, board.ink, cardIds, inkIds, axis)),
      ),
    [commitRig],
  );

  const onReorder = useCallback(
    (direction: ReorderDirection) =>
      commitRig((board, _cardIds, inkIds) => {
        const ink = reorderInkShapes(board.ink, inkIds, direction);
        return ink === board.ink ? board : { ...board, ink };
      }),
    [commitRig],
  );

  const onRouting = useCallback(
    (routing: LineRouting) => {
      rememberArrow({ routing });
      commitRig((board, _cardIds, inkIds) => ({
        ...board,
        ink: board.ink.map((shape) =>
          inkIds.has(shape.id) && isLineShape(shape) ? setLineRouting(shape, routing) : shape,
        ),
      }));
    },
    [commitRig, rememberArrow],
  );

  const onArrowStyle = useCallback(
    (strokeStyle: ArrowStyle) => {
      const { inkSelection } = selectionRef.current;
      if (stateRef.current.present().ink.some((s) => inkSelection.has(s.id) && isLineShape(s))) rememberArrow({ style: strokeStyle });
      commitRig((board, _cardIds, inkIds) => ({
        ...board,
        ink: board.ink.map((shape) =>
          inkIds.has(shape.id) && "x1" in shape ? { ...shape, strokeStyle } : shape,
        ),
      }));
    },
    [commitRig, rememberArrow, stateRef],
  );

  /** Commits a board where edge `edgeId` changed and persists the inbound edges of its target card. */
  const commitEdge = useCallback(
    (next: Board, edgeId: string) => {
      const boardState = stateRef.current;
      boardState.commitBoard(next);
      const edge = next.edges.find((candidate) => candidate.id === edgeId);
      if (edge) void boardState.client.patchIncomingEdges(edge.to, next.edges);
    },
    [stateRef],
  );

  /** Restyles the selected card-bound edge; a routing switch drops any manual bend back to the auto shape. */
  const onEdgeLook = useCallback(
    (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => {
      const edgeId = selectionRef.current.selectedEdge;
      if (!edgeId) return;
      rememberArrow(edgeLookFromPrefs(patch));
      const next = patchEdge(
        stateRef.current.present(),
        edgeId,
        patch.routing ? { ...patch, bend: undefined } : patch,
      );
      if (next) commitEdge(next, edgeId);
    },
    [commitEdge, rememberArrow, stateRef],
  );

  /** Arrow-key nudge: one undoable commit per press, painted instantly (keyboard-driven moves never animate). */
  const nudge = useCallback(
    (dx: number, dy: number) =>
      commitRig((board, cardIds, inkIds) =>
        withRig(board, nudgeSelection(board.cards, board.ink, cardIds, inkIds, dx, dy)),
      ),
    [commitRig],
  );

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

  /** Escape from inside an engaged card's iframe: disengage and hand the keyboard back to the board. */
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
    clearAllSelections,
    selectOnlyCard,
    selectOnlyFrame,
    selectOnlyNote,
    selectOnlyEdge,
    restoreSelectionSnapshot,
    deleteSelection,
    undoCardDelete,
    onStyle,
    onAlign,
    onDistribute,
    onReorder,
    onRouting,
    onArrowStyle,
    commitEdge,
    onEdgeLook,
    nudge,
    duplicateSelection,
    onStructure,
    selectAll,
    onRenameFrame,
    onDeleteFrame,
    onCardEscape,
  };
}
