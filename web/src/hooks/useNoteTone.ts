import { useCallback, useRef, useState } from "react";
import { loadNoteTone, saveNoteTone, toneNotes } from "../engine/noteTone";
import type { MarkTone } from "../../../src/domain/board-values";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";

export interface NoteToneController {
  readonly noteTone: MarkTone;
  readonly noteToneRef: React.RefObject<MarkTone>;
  readonly onNoteTonePick: (tone: MarkTone) => void;
  readonly onNoteBarTone: (tone: MarkTone) => void;
}

function toneBoardNotes(boardState: BoardStateHandle, keys: ReadonlySet<string>, tone: MarkTone): void {
  const present = boardState.present();
  const next = toneNotes(present, keys, tone);
  if (next !== present) boardState.commitBoard(next);
}

export function useNoteTone(
  stateRef: React.RefObject<BoardStateHandle>,
  selectionRef: SelectionController["selectionRef"],
): NoteToneController {
  const [noteTone, setNoteTone] = useState<MarkTone>(loadNoteTone);
  const noteToneRef = useRef(noteTone);
  const rememberNoteTone = useCallback((tone: MarkTone) => {
    noteToneRef.current = tone;
    setNoteTone(tone);
    saveNoteTone(tone);
  }, []);

  const onNoteTonePick = useCallback(
    (tone: MarkTone) => {
      rememberNoteTone(tone);
      const { selectedNotes: keys, editingNote } = selectionRef.current;
      const targetKeys = editingNote === null ? keys : new Set([editingNote]);
      toneBoardNotes(stateRef.current, targetKeys, tone);
    },
    [rememberNoteTone, selectionRef, stateRef],
  );

  const onNoteBarTone = useCallback(
    (tone: MarkTone) => {
      rememberNoteTone(tone);
      const { editingNote } = selectionRef.current;
      if (editingNote === null) return;
      toneBoardNotes(stateRef.current, new Set([editingNote]), tone);
    },
    [rememberNoteTone, selectionRef, stateRef],
  );

  return { noteTone, noteToneRef, onNoteTonePick, onNoteBarTone };
}
