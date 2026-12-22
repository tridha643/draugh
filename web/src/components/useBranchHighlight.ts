import { useMemo } from "react";
import { branchCardIds } from "../engine/cardOrder";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Tool } from "../types";
import type { CanvasStageProps } from "./canvasStageProps";

const hasVisibleTree = (board: CanvasStageProps["state"]["board"], tool: Tool): boolean =>
  (tool === "select" || tool === "hand") && board.cards.length >= 2 && board.edges.length > 0;

const soleSelectedCard = (selection: ReadonlySet<string>): string | null => (selection.size === 1 ? ([...selection][0] ?? null) : null);

export function useBranchHighlight({
  board,
  selection,
  engaged,
  diveId,
  hoverCardId,
  searchMatches,
  tool,
}: Pick<CanvasStageProps, "diveId" | "hoverCardId" | "searchMatches" | "tool"> &
  Pick<SelectionController, "selection" | "engaged"> & { readonly board: CanvasStageProps["state"]["board"] }) {
  const activeCardId = diveId ?? engaged ?? soleSelectedCard(selection);
  const canHighlightTree = searchMatches === null && hasVisibleTree(board, tool);
  const edgeFocusId = canHighlightTree ? (activeCardId ?? hoverCardId) : null;
  const branchFocusId = canHighlightTree ? activeCardId : null;
  const activeBranch = useMemo(
    () => (branchFocusId ? branchCardIds(board.cards, board.edges, branchFocusId) : null),
    [board.cards, board.edges, branchFocusId],
  );

  const dimOf = (cardId: string): "search" | "branch" | undefined => {
    if (searchMatches !== null) return searchMatches.has(cardId) ? undefined : "search";
    if (activeBranch !== null) return activeBranch.has(cardId) ? undefined : "branch";
    return undefined;
  };

  return { activeCardId, edgeFocusId, dimOf };
}
