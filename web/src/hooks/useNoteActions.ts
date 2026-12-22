import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isPromptMuted,
  mutePrompts,
  PROMPT_MUTE_MS,
  promptConfirmText,
  promptNoteText,
  type PickedElement,
  type PromptMutes,
} from "../engine/bridge";
import type { Camera } from "../engine/camera";
import { writeClipboard } from "../engine/clipboard";
import {
  agentPasteBlock,
  arrowNoteSpot,
  clearNoteSpot,
  findNote,
  isLocalNoteId,
  loadNoteTone,
  NOTE_H,
  noteEditOutcome,
  noteOffsetAt,
  notePosition,
  noteSizeOf,
  noteTargetBounds,
  saveNoteTone,
  tabNoteSpot,
  targetLookup,
  toneField,
  toneNotes,
  type NoteCommitVia,
} from "../engine/notes";
import { noteTargetAt } from "../engine/noteTargets";
import { isLineShape } from "../engine/riggingGeometry";
import type { Board, Mark } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { MarkTone } from "../../../src/domain/board-values";
import type { useBoardState } from "../useBoardState";
import {
  newId,
  nextMarkLabel,
  NO_NOTES,
  NOTE_SNAP_PX,
  noteObstacles,
  noteSpotBeside,
  PICKED_NOTE_DX,
  visibleInk,
} from "./canvasHelpers";
import { queryNoteEl } from "./gestureDom";
import type { SelectionController } from "./useSelectionState";

type BoardStateHandle = ReturnType<typeof useBoardState>;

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

export interface NoteActionsController {
  readonly noteTone: MarkTone;
  readonly sendingReview: boolean;
  readonly reviewStatus: string | null;
  readonly unsubmittedMarks: readonly Mark[];
  readonly startNote: (world: Point) => void;
  readonly onNoteInput: (id: string, text: string) => void;
  readonly onNoteCommit: (id: string, raw: string, via: NoteCommitVia, touched: boolean) => void;
  readonly onNoteEditing: (key: string, editing: boolean) => void;
  readonly onNoteTonePick: (tone: MarkTone) => void;
  readonly onNoteBarTone: (tone: MarkTone) => void;
  readonly onResolve: (id: string) => void;
  readonly onResolveSelectedNote: () => void;
  readonly onPicked: (cardId: string, picked: PickedElement) => void;
  readonly onCardPrompt: (cardId: string, text: string) => void;
  readonly onSubmitReview: () => Promise<void>;
  readonly onSendMark: (id: string) => Promise<boolean>;
  readonly onCopyForAgent: (id: string) => Promise<boolean>;
}

export function useNoteActions(options: UseNoteActionsOptions): NoteActionsController {
  const { board, stateRef, worldRef, cameraRef, revealFrame, selectionState, afterCreate, showToast } = options;
  const { setEditingNote, setFocusMark, setInspectId, setSelectedNotes, selectionRef } = selectionState;

  /** Paper tone new sticky notes start with (`desk.note.tone`); picked in the Note tool's sub-bar or a selected note's toolbar. */
  const [noteTone, setNoteTone] = useState<MarkTone>(loadNoteTone);
  const noteToneRef = useRef(noteTone);
  const rememberNoteTone = useCallback((tone: MarkTone) => {
    noteToneRef.current = tone;
    setNoteTone(tone);
    saveNoteTone(tone);
  }, []);

  const [sendingReview, setSendingReview] = useState(false);
  const [receipt, setReceipt] = useState<{ seq: number; board: string } | null>(null);
  const [reviewStatus, setReviewStatus] = useState<string | null>(null);
  const client = stateRef.current.client;
  useEffect(() => {
    if (!receipt || receipt.board !== client.board) {
      setReviewStatus(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const poll = async () => {
      const status = await client.reviewStatus(receipt.seq);
      if (stopped) return;
      if (status) setReviewStatus({
        saved: "Review saved", checking: "Checking delivery", blocked: "Delivery blocked",
        accepted: "Accepted by T3", read: "Read by agent",
      }[status]);
      if (status === "read" || Date.now() - started > 120000) {
        timer = setTimeout(() => setReviewStatus(null), 5000);
      } else {
        timer = setTimeout(poll, 3000);
      }
    };
    setReviewStatus("Review saved");
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [client, receipt]);
  const promptMutesRef = useRef<PromptMutes>(new Map());

  const unsubmittedMarks = useMemo(
    () =>
      board.marks.filter(
        (mark) => mark.authorKind !== "agent" && mark.status === "open" && !mark.submittedAt,
      ),
    [board.marks],
  );

  /**
   * On or near any canvas object (ink shape, card, edge, agent primitive, frame): a note pinned to it with a dashed
   * leader. On empty floor: a free-floating sticky note.
   */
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
    [afterCreate, cameraRef, setFocusMark, setSelectedNotes, stateRef],
  );

  const onNoteInput = useCallback(
    (id: string, text: string) => {
      stateRef.current.syncNote(id, text);
    },
    [stateRef],
  );

  /**
   * An edit ended. Save, Tab and blur keep the text (an empty unsaved note goes, except on a blur after typing);
   * Escape puts the last committed text back, or discards a note that never had any. Tab also spawns the next sticky
   * note beside this one (or below when that spot is taken), same tone, focused.
   */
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

  /** Recolors the note being edited (its caret stays put), else every selected note; the tone also becomes the default for the next note. */
  const onNoteTonePick = useCallback(
    (tone: MarkTone) => {
      rememberNoteTone(tone);
      const { selectedNotes: keys, editingNote } = selectionRef.current;
      const boardState = stateRef.current;
      const present = boardState.present();
      const targetKeys = editingNote === null ? keys : new Set([editingNote]);
      const next = toneNotes(present, targetKeys, tone);
      if (next !== present) boardState.commitBoard(next);
    },
    [rememberNoteTone, selectionRef, stateRef],
  );

  /** The Note tool's sub-bar sets the tone for new notes, and recolors a note while it is being written. */
  const onNoteBarTone = useCallback(
    (tone: MarkTone) => {
      rememberNoteTone(tone);
      const { editingNote } = selectionRef.current;
      if (editingNote === null) return;
      const boardState = stateRef.current;
      const present = boardState.present();
      const next = toneNotes(present, new Set([editingNote]), tone);
      if (next !== present) boardState.commitBoard(next);
    },
    [rememberNoteTone, selectionRef, stateRef],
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

  /**
   * A picked element becomes a card-anchored `#mN` note at the element's height (nudged down past any neighbouring
   * card or note), posted right away with `target.element`.
   */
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

  /** Per-note Send: waits for the note's own save, then sends that one mark. An unsaved note sends nothing, never the board. */
  const onSendMark = useCallback(
    async (id: string, message?: string): Promise<boolean> => {
      const boardState = stateRef.current;
      if (!boardState.client.online) {
        showToast("Offline — note stays local until reconnected");
        return false;
      }
      const result = await boardState.submitFeedback({ markIds: [id], message });
      if (!result) showToast("Couldn’t send note to agent");
      else if (result.count === 0) showToast("Nothing sent — this note isn’t saved yet");
      else setReceipt({ seq: result.seq, board: boardState.client.board });
      return result !== null && result.count > 0;
    },
    [showToast, stateRef],
  );

  /**
   * A card script called `sendPrompt(text)`. Card content is untrusted, so nothing reaches the agent until the
   * human confirms the exact text; a decline mutes that card's prompts so a script cannot nag with dialogs.
   */
  const onCardPrompt = useCallback(
    (cardId: string, text: string) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      const card = present.cards.find((candidate) => candidate.id === cardId);
      const mutes = promptMutesRef.current;
      if (!card || isPromptMuted(mutes, cardId, Date.now())) return;
      if (!window.confirm(promptConfirmText(card.title, text))) {
        mutePrompts(mutes, cardId, Date.now());
        showToast(`Prompt dismissed · muted “${card.title}” for ${PROMPT_MUTE_MS / 1000}s`);
        return;
      }
      const spot = clearNoteSpot(
        { x: card.frame.x + card.frame.w + PICKED_NOTE_DX, y: card.frame.y },
        noteObstacles(present),
      );
      const mark: Mark = {
        id: newId("local"),
        label: nextMarkLabel(present.marks),
        cardId,
        status: "open",
        note: { text: promptNoteText(card.title, text), ...noteOffsetAt(card.frame, spot) },
      };
      boardState.commitBoard({ ...present, marks: [...present.marks, mark] });
      void onSendMark(mark.id, text);
    },
    [onSendMark, showToast, stateRef],
  );

  const onSubmitReview = useCallback(async () => {
    const boardState = stateRef.current;
    if (!boardState.client.online) {
      showToast("Offline — notes stay local until reconnected");
      return;
    }
    setSendingReview(true);
    try {
      const result = await boardState.submitFeedback();
      if (!result) showToast("Couldn’t send review to agent");
      else if (result.count === 0) showToast("No new notes to send");
      else setReceipt({ seq: result.seq, board: boardState.client.board });
    } finally {
      setSendingReview(false);
    }
  }, [showToast, stateRef]);

  const onCopyForAgent = useCallback(
    async (id: string): Promise<boolean> => {
      const present = stateRef.current.present();
      const mark = findNote(present.marks, id);
      if (!mark) return false;
      const card = present.cards.find((card) => card.id === mark.cardId);
      const copied = await writeClipboard(agentPasteBlock(mark, card?.title ?? null, card?.rev));
      showToast(copied ? "Copied — paste it to your agent" : "Couldn’t copy to clipboard");
      return copied;
    },
    [showToast, stateRef],
  );

  return {
    noteTone,
    sendingReview,
    reviewStatus,
    unsubmittedMarks,
    startNote,
    onNoteInput,
    onNoteCommit,
    onNoteEditing,
    onNoteTonePick,
    onNoteBarTone,
    onResolve,
    onResolveSelectedNote,
    onPicked,
    onCardPrompt,
    onSubmitReview,
    onSendMark,
    onCopyForAgent,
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
