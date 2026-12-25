import { isItemLocked } from "../engine/structure";
import { lazy, type ReactElement } from "react";
import { edgeGeometry } from "../engine/edgeGeometry";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { FRAME_LABEL_H } from "../engine/canvasFrames";
import { findNote } from "../engine/notes";
import { notePosition, openNoteBoxes, type TargetLookup } from "../engine/noteTargetBounds";
import { noteSizeOf } from "../engine/notePlacement";
import { sharedNoteTone } from "../engine/noteTone";
import { selectionBounds } from "../engine/inkShapeBounds";
import { NO_SHAPES } from "../hooks/emptyCollections";
import { EDGE_TOOLBAR_GAP_PX, worldToScreenBox } from "../hooks/screenScale";
import { isTouchScreen } from "../engine/device";
import { CARD_CHROME_PX } from "../engine/sizing";
import type { CameraController } from "../hooks/useCameraController";
import type { CanvasGesturesController } from "../hooks/useCanvasGestures";
import type { NoteActionsController } from "../hooks/useNoteActions";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card, Edge, Frame, InkShape, Mark, Tool } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { useBoardState } from "../hooks/useBoardState";
import { loadSelectionToolbar } from "./panelLoaders";

const SelectionToolbar = lazy(loadSelectionToolbar);

interface ActiveToolbarInput {
  readonly onOpen: (() => void) | undefined;
  readonly onAsk: () => void;
  readonly onExportPdf: () => void;
  readonly board: ReturnType<typeof useBoardState>["board"];
  readonly camera: CameraController["camera"];
  readonly viewport: CameraController["viewport"];
  readonly tool: Tool;
  readonly rigging: boolean;
  readonly interacting: boolean;
  readonly rigActive: CanvasGesturesController["rigActive"];
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly selection: SelectionController;
  readonly notes: NoteActionsController;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
}

export function buildActiveToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, selection: sel } = input;
  const editingMark: Mark | undefined =
    sel.editingNote === null ? undefined : findNote(board.marks, sel.editingNote);
  return (
    (editingMark ? null : rigToolbar(input)) ??
    noteToolbar(input, editingMark) ??
    notesToolbar(input) ??
    edgeToolbar(input) ??
    frameToolbar(input)
  );
}

const onlyNotesSelected = (sel: SelectionController): boolean =>
  sel.selection.size === 0 && sel.inkSelection.size === 0;

const loneNoteKey = (sel: SelectionController): string | undefined =>
  onlyNotesSelected(sel) && sel.selectedNotes.size === 1 ? [...sel.selectedNotes][0] : undefined;

const isOneGroup = (shapes: readonly InkShape[]): boolean =>
  !!shapes[0]?.groupId && shapes.every((s) => s.groupId === shapes[0]?.groupId);

function rigToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, rigging, interacting, rigActive, selectedCards, selectedShapes, selection: sel } = input;
  const rigBounds = rigging ? selectionBounds(selectedCards, selectedShapes) : null;
  if (!rigBounds) return null;
  const cardActions = selectedCards.length ? { onAsk: input.onAsk, onExportPdf: input.onExportPdf } : {};
  const inkOnly = selectedShapes.length > 0 && !selectedCards.length;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox(rigBounds, camera)}
      viewport={viewport}
      interacting={interacting || rigActive !== null}
      cardCount={selectedCards.length}
      onOpen={input.onOpen}
      {...cardActions}
      chromePx={selectedCards.length > 0 ? CARD_CHROME_PX * (isTouchScreen() ? Math.max(1, camera.z) : camera.z) : 0}
      shapes={selectedShapes}
      onStructure={inkOnly ? sel.onStructure : undefined}
      locked={selectedShapes.some((s) => isItemLocked(board.frames, s))}
      grouped={isOneGroup(selectedShapes)}
      onStyle={sel.onStyle}
      onAlign={sel.onAlign}
      onDistribute={sel.onDistribute}
      onReorder={sel.onReorder}
      onDuplicate={sel.duplicateSelection}
      onDelete={sel.deleteSelection}
      onRouting={sel.onRouting}
      onArrowStyle={sel.onArrowStyle}
    />
  );
}

function pickNote(input: ActiveToolbarInput, editingMark: Mark | undefined): { readonly note: Mark; readonly at: Point; readonly actions: boolean } | null {
  const { board, tool, selection: sel, targets } = input;
  const loneNote = loneNoteKey(sel);
  const noteCandidate =
    editingMark ??
    (tool === "select" && loneNote !== undefined ? findNote(board.marks, loneNote) : undefined);
  if (!noteCandidate?.note || noteCandidate.status === "resolved") return null;
  const at = notePosition(noteCandidate, targets);
  if (!at) return null;
  return { note: noteCandidate, at, actions: editingMark === undefined || loneNote === sel.editingNote };
}

function noteToolbar(input: ActiveToolbarInput, editingMark: Mark | undefined): ReactElement | null {
  const picked = pickNote(input, editingMark);
  if (!picked) return null;
  const { note: noteSel, at: noteAt, actions: noteActions } = picked;
  const { camera, viewport, interacting, selection: sel, notes } = input;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox({ ...noteAt, ...noteSizeOf(noteSel) }, camera)}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      note={{ tone: noteSel.note?.tone ?? "default" }}
      onNoteTone={notes.onNoteTonePick}
      onResolve={noteActions ? notes.onResolveSelectedNote : undefined}
      onDelete={noteActions ? sel.deleteSelection : undefined}
    />
  );
}

function notesToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, tool, interacting, selection: sel, notes, targets } = input;
  if (tool !== "select" || !onlyNotesSelected(sel) || sel.selectedNotes.size <= 1) return null;
  const notesBounds = unionBoundsOrNull(
    openNoteBoxes(board.marks, targets).flatMap((note) =>
      sel.selectedNotes.has(note.key) ? [note.box] : [],
    ),
  );
  if (!notesBounds) return null;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox(notesBounds, camera)}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      note={{ tone: sharedNoteTone(board.marks, sel.selectedNotes) }}
      onNoteTone={notes.onNoteTonePick}
      onDelete={sel.deleteSelection}
    />
  );
}

function edgeToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, tool, interacting, selection: sel, frames } = input;
  const edgeSel: Edge | undefined =
    sel.selectedEdge === null
      ? undefined
      : board.edges.find((edge) => edge.id === sel.selectedEdge);
  const edgeFrom = edgeSel && frames.get(edgeSel.from);
  const edgeTo = edgeSel && frames.get(edgeSel.to);
  if (tool !== "select" || !edgeSel || !edgeFrom || !edgeTo) return null;
  const mid = edgeGeometry(edgeFrom, edgeTo, edgeSel).mid;
  const edgeAnchor: Bounds = {
    x: mid.x * camera.z + camera.x - EDGE_TOOLBAR_GAP_PX,
    y: mid.y * camera.z + camera.y - EDGE_TOOLBAR_GAP_PX,
    w: EDGE_TOOLBAR_GAP_PX * 2,
    h: EDGE_TOOLBAR_GAP_PX * 2,
  };
  return (
    <SelectionToolbar
      anchor={edgeAnchor}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      edge={edgeSel}
      onEdgeLook={sel.onEdgeLook}
      onDelete={sel.deleteSelection}
    />
  );
}

function frameToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, tool, interacting, selection: sel } = input;
  const frameSel =
    tool === "select" && sel.selectedFrame !== null
      ? board.frames.find((frame) => frame.id === sel.selectedFrame)
      : undefined;
  if (!frameSel) return null;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox(
        {
          x: frameSel.x,
          y: frameSel.y - FRAME_LABEL_H,
          w: frameSel.w,
          h: frameSel.h + FRAME_LABEL_H,
        },
        camera,
      )}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      frame
      onAsk={input.onAsk}
      onStructure={sel.onStructure}
      locked={isItemLocked(board.frames, frameSel)}
      clip={frameSel.clip !== false}
      onDelete={sel.deleteSelection}
    />
  );
}
