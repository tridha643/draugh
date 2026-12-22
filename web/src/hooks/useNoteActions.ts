import { useCallback, useMemo } from "react";
import type { PickedElement } from "../engine/bridge";
import type { Camera } from "../engine/camera";
import { arrowNoteSpot, clearNoteSpot, NOTE_H, noteOffsetAt, noteSizeOf, tabNoteSpot } from "../engine/notePlacement";
import { findNote, isLocalNoteId } from "../engine/notes";
import { toneField } from "../engine/noteTone";
import { noteEditOutcome, type NoteCommitVia } from "../engine/noteEditing";
import { notePosition, noteTargetBounds, targetLookup } from "../engine/noteTargetBounds";
import { noteTargetAt } from "../engine/noteTargets";
import { isLineShape } from "../engine/rigShapes";
import type { Board, Mark } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { queryNoteEl } from "./canvasElements";
import { NO_NOTES } from "./emptyCollections";
import { newId } from "./newIds";
import { nextMarkLabel, NOTE_SNAP_PX, noteObstacles, noteSpotBeside, PICKED_NOTE_DX } from "./newNotes";
import { visibleInk } from "./visibleInk";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";
import { useNoteTone, type NoteToneController } from "./useNoteTone";
import { useAgentFeedback, type AgentFeedback } from "./useAgentFeedback";

export interface UseNoteActionsOptions {
  readonly board: Board;
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly cameraRef: React.RefObject<Camera>;
  readonly revealFrame: (bounds: Bounds) => void;
  readonly selectionState: SelectionController;
  readonly afterCreate: () => boolean;
  readonly showToast: (text: string) => void;
}

export interface NoteActionsController
  extends Omit<NoteToneController, "noteToneRef">, AgentFeedback {
  readonly unsubmittedMarks: readonly Mark[];
  readonly startNote: (world: Point) => void;
  readonly onNoteInput: (id: string, text: string) => void;
  readonly onNoteCommit: (id: string, raw: string, via: NoteCommitVia, touched: boolean) => void;
  readonly onNoteEditing: (key: string, editing: boolean) => void;
  readonly onResolve: (id: string) => void;
  readonly onResolveSelectedNote: () => void;
  readonly onPicked: (cardId: string, picked: PickedElement) => void;
}

export function useNoteActions(options: UseNoteActionsOptions): NoteActionsController {
  const { board, stateRef, worldRef, cameraRef, revealFrame, selectionState, afterCreate, showToast } = options;
  const { setEditingNote, setFocusMark, setInspectId, setSelectedNotes, selectionRef } = selectionState;

  const { noteToneRef, ...noteToneState } = useNoteTone(stateRef, selectionRef);

  const agentFeedback = useAgentFeedback(stateRef, showToast);

  const unsubmittedMarks = useMemo(
    () =>
      board.marks.filter(
        (mark) => mark.authorKind !== "agent" && mark.status === "open" && !mark.submittedAt,
      ),
    [board.marks],
  );

  const startNote = useCallback(
    (world: Point) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      const targetRef = noteTargetAt(
        { ...present, ink: visibleInk(present) },
        world,
        NOTE_SNAP_PX / cameraRef.current.z,
      );
      const targetBox = targetRef ? targetLookup(present)(targetRef) : null;
      const shape =
        targetRef?.kind === "shape"
          ? present.ink.find((candidate) => candidate.id === targetRef.id)
          : undefined;
      const obstacles = noteObstacles(present);
      let spot = world;
      if (shape && isLineShape(shape) && shape.kind === "arrow") {
        spot = arrowNoteSpot(shape, obstacles);
      } else if (targetBox) {
        spot = noteSpotBeside(targetBox, world, obstacles);
      }

      const mark: Mark = {
        id: newId("local"),
        label: nextMarkLabel(present.marks),
        cardId: targetRef?.kind === "card" ? targetRef.id : null,
        ...(targetBox && targetRef ? { targetRef } : {}),
        status: "open",
        note: { text: "", ...noteOffsetAt(targetBox, spot), ...toneField(noteToneRef.current) },
      };
      boardState.commitBoard({ ...present, marks: [...present.marks, mark] });
      setSelectedNotes(NO_NOTES);
      setFocusMark(mark.id);
      afterCreate();
    },
    [afterCreate, cameraRef, noteToneRef, setFocusMark, setSelectedNotes, stateRef],
  );

  const onNoteInput = useCallback(
    (id: string, text: string) => {
      stateRef.current.syncNote(id, text);
    },
    [stateRef],
  );

  const onNoteCommit = useCallback(
    (id: string, raw: string, via: NoteCommitVia, touched: boolean) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      const mark = present.marks.find((candidate) => candidate.id === id);
      if (!mark?.note) return;

      const saved = !isLocalNoteId(id);
      const outcome = noteEditOutcome({
        via,
        text: raw.trim(),
        committed: mark.note.text,
        saved,
        fresh: !saved || mark.clientKey !== undefined,
        touched,
      });

      let marks = present.marks;
      if (outcome.kind === "discard") {
        marks = saved
          ? marks.map((entry) => (entry.id === id ? { ...entry, status: "resolved" as const } : entry))
          : marks.filter((entry) => entry.id !== id);
      } else if (outcome.text !== mark.note.text) {
        marks = marks.map((entry) =>
          entry.id === id && entry.note
            ? { ...entry, note: { ...entry.note, text: outcome.text } }
            : entry,
        );
      }

      if (via === "tab") {
        const spawned = spawnTabFollowerNote(present, marks, mark, worldRef.current);
        if (spawned) {
          marks = [...marks, spawned];
          setFocusMark(spawned.id);
        }
      } else {
        setFocusMark((current) => (current === id ? null : current));
      }

      if (marks !== present.marks) boardState.commitBoard({ ...present, marks });
      boardState.endNoteEdit(id);
      if (outcome.kind === "discard" && saved) void boardState.client.resolveMark(id);
    },
    [setFocusMark, stateRef, worldRef],
  );

  const onNoteEditing = useCallback(
    (key: string, editing: boolean) => {
      setEditingNote((previous) => {
        if (editing) return key;
        return previous === key ? null : previous;
      });
    },
    [setEditingNote],
  );

  const onResolve = useCallback(
    (id: string) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      boardState.commitBoard({
        ...present,
        marks: present.marks.map((mark) =>
          mark.id === id ? { ...mark, status: "resolved" } : mark,
        ),
      });
      if (!id.startsWith("local-")) void boardState.client.resolveMark(id);
    },
    [stateRef],
  );

  const onResolveSelectedNote = useCallback(() => {
    const [key] = selectionRef.current.selectedNotes;
    const mark = key === undefined ? undefined : findNote(stateRef.current.present().marks, key);
    setSelectedNotes(NO_NOTES);
    if (mark) onResolve(mark.id);
  }, [onResolve, selectionRef, setSelectedNotes, stateRef]);

  const onPicked = useCallback(
    (cardId: string, picked: PickedElement) => {
      setInspectId(null);
      const boardState = stateRef.current;
      const present = boardState.present();
      const card = present.cards.find((candidate) => candidate.id === cardId);
      if (!card) return;
      const offsetY = Math.min(Math.max(0, picked.rect.y), Math.max(0, card.frame.h - 40));
      const spot = clearNoteSpot(
        { x: card.frame.x + card.frame.w + PICKED_NOTE_DX, y: card.frame.y + offsetY },
        noteObstacles(present),
      );
      const mark: Mark = {
        id: newId("local"),
        label: nextMarkLabel(present.marks),
        cardId,
        status: "open",
        note: { text: "", ...noteOffsetAt(card.frame, spot) },
        element: picked.element,
      };
      boardState.commitBoard({ ...present, marks: [...present.marks, mark] });
      setFocusMark(mark.id);
      boardState.persistNoteNow(mark.id);
      revealFrame({ ...spot, ...noteSizeOf(mark.note) });
    },
    [revealFrame, setFocusMark, setInspectId, stateRef],
  );

  return {
    ...noteToneState,
    ...agentFeedback,
    unsubmittedMarks,
    startNote,
    onNoteInput,
    onNoteCommit,
    onNoteEditing,
    onResolve,
    onResolveSelectedNote,
    onPicked,
  };
}

function spawnTabFollowerNote(
  present: Board,
  marks: readonly Mark[],
  sourceMark: Mark,
  worldElement: HTMLElement | null,
): Mark | null {
  if (!sourceMark.note) return null;
  const presentTargets = targetLookup(present);
  const position = notePosition(sourceMark, presentTargets);
  if (!position) return null;
  const targetFrame = noteTargetBounds(sourceMark, presentTargets);
  const tone = sourceMark.note.tone;
  const noteElement = queryNoteEl(worldElement, sourceMark.id);
  const height = noteElement?.offsetHeight ?? NOTE_H;
  const spot = tabNoteSpot(
    position,
    height,
    noteObstacles({ ...present, marks }),
    noteSizeOf(sourceMark.note).w,
  );
  return {
    id: newId("local"),
    label: nextMarkLabel(marks),
    cardId: targetFrame ? sourceMark.cardId : null,
    ...(targetFrame && sourceMark.targetRef ? { targetRef: sourceMark.targetRef } : {}),
    status: "open",
    note: { text: "", ...noteOffsetAt(targetFrame, spot), ...(tone ? { tone } : {}) },
  };
}
