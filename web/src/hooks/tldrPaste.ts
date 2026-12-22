import type { Board } from "../types";
import { newId } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { importRecords } from "../engine/tldrImport";
import { clipboardRecords } from "../engine/tldrClipboard";

function soleFrame(frames: Board["frames"], ink: Board["ink"]): string | null {
  const [frame] = frames;
  if (!frame || frames.length !== 1) return null;
  return ink.every((shape) => shape.parentId === frame.id) ? frame.id : null;
}

export function pasteTldrCopy(options: CardInsertionOptions, copy: string): void {
  const { stateRef, cameraController, selectionState, showToast } = options;
  const { restoreSelectionSnapshot, setEngaged } = selectionState;
  const state = stateRef.current;
  const board = state.present();
  const { next, warnings } = importRecords(board, clipboardRecords(copy), newId("tldr"), cameraController.viewCenter());
  const ink = next.ink.slice(board.ink.length);
  const frames = next.frames.slice(board.frames.length);
  const frame = soleFrame(frames, ink);
  state.commitBoard(next);
  setEngaged(null);
  restoreSelectionSnapshot({
    ink: new Set(frame ? [] : ink.map((s) => s.id)), frame, cards: new Set(), notes: new Set(), edge: null,
  });
  if (warnings.length) showToast(warnings.join(". "));
}
