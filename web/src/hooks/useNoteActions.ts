import { useCallback, useMemo, useRef } from "react";
import type { PickedElement } from "../engine/bridge";
import type { Camera } from "../engine/camera";
import { NOTE_H, noteOffsetAt, noteSizeOf, tabNoteSpot } from "../engine/notePlacement";
import { findNote, isLocalNoteId, noteKey } from "../engine/notes";
import { isUnsentNote } from "../engine/sentNotes";
import { toneField } from "../engine/noteTone";
import { noteEditOutcome, type NoteCommitVia } from "../engine/noteEditing";
import { notePosition, noteTargetBounds, targetLookup } from "../engine/noteTargetBounds";
import { noteTargetAt } from "../engine/noteTargets";
import type { Board, InkShape, Mark } from "../types";
import type { Point } from "../../../src/domain/geo";
import { queryNoteEl } from "./canvasElements";
import { NO_NOTES } from "./emptyCollections";
import { NOTE_SNAP_PX, openNoteMark, withNoteMark, noteObstacles, newNoteSpot, noteSpotBeside } from "./newNotes";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";
import { useNoteTone, type NoteToneController } from "./useNoteTone";
import { useAgentFeedback, type AgentFeedback } from "./useAgentFeedback";

export interface UseNoteActionsOptions {
  readonly board: Board;
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly cameraRef: React.RefObject<Camera>;
  readonly selectionState: SelectionController;
  readonly afterCreate: () => boolean;
  readonly showToast: (text: string) => void;
}

export interface NoteActionsController
  extends Omit<NoteToneController, "noteToneRef">, AgentFeedback {
  readonly unsubmittedMarks: readonly Mark[];
  readonly startNote: (world: Point, ink: readonly InkShape[]) => void;
  readonly onNoteInput: (id: string, text: string) => void;
  readonly onNoteCommit: (id: string, raw: string, via: NoteCommitVia, touched: boolean) => void;
  readonly onNoteEditing: (key: string, editing: boolean) => void;
  readonly onResolve: (id: string) => void;
  readonly onResolveSelectedNote: () => void;
  readonly onPicked: (cardId: string, picked: PickedElement) => void;
}

export function useNoteActions(options: UseNoteActionsOptions): NoteActionsController {
  const { board, stateRef, worldRef, cameraRef, selectionState, afterCreate, showToast } = options;
  const { clearAllSelections, setEditingNote, setFocusMark, setInspectId, setSelectedNotes, selectionRef } = selectionState;

  const { noteToneRef, ...noteToneState } = useNoteTone(stateRef, selectionRef);

  const agentFeedback = useAgentFeedback(stateRef, worldRef, showToast);
  const { onSubmitReview } = agentFeedback;

  const unsubmittedMarks = useMemo(() => board.marks.filter(isUnsentNote), [board.marks]);

  const startNote = useCallback(
    (world: Point, ink: readonly InkShape[]) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      const visual = { ...present, ink };
      const targetRef = noteTargetAt(visual, world, NOTE_SNAP_PX / cameraRef.current.z);
      const targetBox = targetRef ? targetLookup(visual)(targetRef) : null;
      const shape = targetRef?.kind === "shape" ? ink.find((s) => s.id === targetRef.id) : undefined;
      const spot = newNoteSpot(visual, world, shape, targetBox);

      const mark: Mark = {
        ...openNoteMark(present.marks, targetRef?.kind === "card" ? targetRef.id : null, {
          text: "",
          ...noteOffsetAt(targetBox, spot),
          ...toneField(noteToneRef.current),
        }),
        ...(targetBox && targetRef ? { targetRef } : {}),
      };
      boardState.commitBoard(withNoteMark(present, mark));
      clearAllSelections({ includeEngaged: true });
      setFocusMark(mark.id);
      afterCreate();
    },
    [afterCreate, cameraRef, clearAllSelections, noteToneRef, setFocusMark, stateRef],
  );

  const onNoteInput = useCallback(
    (id: string, text: string) => {
      stateRef.current.syncNote(id, text);
    },
    [stateRef],
  );

  const writtenRef = useRef(new Set<string>());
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
        fresh: isNeverWritten(mark, writtenRef.current),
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
      if (via === "send") void onSubmitReview();
    },
    [onSubmitReview, setFocusMark, stateRef, worldRef],
  );

  const onNoteEditing = useCallback(
    (key: string, editing: boolean) => {
      setEditingNote((previous) => {
        if (editing) return key;
        return previous === key ? null : previous;
      });
      if (!editing) setFocusMark((current) => (current === key ? null : current));
    },
    [setEditingNote, setFocusMark],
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
      const spot = noteSpotBeside(card.frame, { x: card.frame.x, y: card.frame.y + offsetY }, noteObstacles(present));
      const mark: Mark = {
        ...openNoteMark(present.marks, cardId, { text: "", ...noteOffsetAt(card.frame, spot) }),
        element: picked.element,
      };
      boardState.commitBoard(withNoteMark(present, mark));
      setFocusMark(mark.id);
      boardState.persistNoteNow(mark.id);
    },
    [setFocusMark, setInspectId, stateRef],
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

function isNeverWritten(mark: Mark, written: Set<string>): boolean {
  const key = noteKey(mark);
  if (mark.note?.text) written.add(key);
  return !written.has(key) && (isLocalNoteId(mark.id) || mark.clientKey !== undefined);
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
    noteSizeOf(sourceMark).w,
  );
  return {
    ...openNoteMark(marks, targetFrame ? sourceMark.cardId : null, {
      text: "",
      ...noteOffsetAt(targetFrame, spot),
      ...(tone ? { tone } : {}),
    }),
    ...(targetFrame && sourceMark.targetRef ? { targetRef: sourceMark.targetRef } : {}),
  };
}
