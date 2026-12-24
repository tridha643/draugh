import { lazy, Suspense, useMemo, type ReactElement } from "react";
import { noteKey } from "../engine/notes";
import { notePosition } from "../engine/noteTargetBounds";
import { noteSendState } from "../engine/sentNotes";
import { ZOOM_FAR } from "../hooks/screenScale";
import { MarkNote } from "../primitives/MarkNote";
import type { CanvasStageProps } from "./canvasStageProps";

const TextDraftInput = lazy(() =>
  import("./TextDraftInput").then((mod) => ({ default: mod.TextDraftInput })),
);

export function NotesLayer({
  state,
  selection: sel,
  notes,
  gestures,
  targets,
  textDraft,
  z,
}: Pick<CanvasStageProps, "state" | "selection" | "notes" | "gestures" | "targets" | "textDraft"> & { readonly z: number }): ReactElement {
  const { board, readonly: readonlyBoard, sentTexts } = state;
  const noteItems = useMemo(
    () =>
      board.marks.flatMap((mark) => {
        const position = notePosition(mark, targets);
        return position ? [{ mark, at: position }] : [];
      }),
    [board.marks, targets],
  );
  return (
    <div className="notes-layer" data-zoom-far={z < ZOOM_FAR || undefined}>
      {noteItems.map(({ mark, at }) => (
        <MarkNote
          key={mark.clientKey ?? mark.id}
          mark={mark}
          at={at}
          autoFocus={sel.focusMark === mark.id}
          selected={sel.selectedNotes.has(noteKey(mark))}
          sendState={noteSendState(mark, sentTexts.get(mark.id))}
          onInput={notes.onNoteInput}
          onCommit={notes.onNoteCommit}
          onEditing={notes.onNoteEditing}
          onResolve={notes.onResolve}
          onCopyForAgent={notes.onCopyForAgent}
          onSend={readonlyBoard ? undefined : notes.onSendMark}
          onHeadPointerDown={gestures.onNoteHead}
          onResizePointerDown={gestures.onNoteResize}
        />
      ))}
      {textDraft && (
        <Suspense fallback={null}>
          <TextDraftInput
            key={textDraft.key}
            at={textDraft}
            z={z}
            onDone={gestures.onTextDone}
          />
        </Suspense>
      )}
    </div>
  );
}
