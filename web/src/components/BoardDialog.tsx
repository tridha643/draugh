import { lazy, Suspense, useMemo, type ReactElement } from "react";
import { itemsInFrame } from "../engine/canvasFrames";
import type { DialogMode } from "../hooks/boardPanels";
import type { BoardHudProps } from "./boardHudProps";

const GenerateDialog = lazy(() =>
  import("./GenerateDialog").then((mod) => ({ default: mod.GenerateDialog })),
);

export function BoardDialog({
  state,
  selection: sel,
  insertions,
  chrome,
  dialog,
}: Pick<BoardHudProps, "state" | "selection" | "insertions" | "chrome"> & { readonly dialog: DialogMode | null }): ReactElement | null {
  const { board, readonly: readonlyBoard } = state;
  const references = useMemo(() => {
    if (dialog !== "moodboard" && dialog !== "ask") return [];
    const frame = board.frames.find((f) => f.id === sel.selectedFrame);
    const ids = frame ? new Set(itemsInFrame(board, frame).cards) : sel.selection;
    return board.cards.filter((card) => ids.has(card.id) && !card.x?.pending);
  }, [board, dialog, sel.selectedFrame, sel.selection]);
  if (!dialog || readonlyBoard) return null;
  return (
    <Suspense fallback={null}>
      <GenerateDialog
        key={dialog}
        mode={dialog}
        onClose={chrome.closeDialog}
        onPlace={insertions.placeDiagram}
        onMermaidCard={insertions.placeMermaidCard}
        onSend={insertions.onDialogSend}
        references={references}
        onRequest={insertions.sendSelectionRequest}
        onEmbed={insertions.onDialogEmbed}
      />
    </Suspense>
  );
}
