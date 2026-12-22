import { useMemo } from "react";
import { orderCards } from "./engine/cardOrder";
import { targetLookup, type TargetLookup } from "./engine/noteTargetBounds";
import { createSnapTargetIndex } from "./engine/snap";
import { snapTargets } from "./engine/snapTargets";
import { NO_PRIMITIVES } from "./hooks/emptyCollections";
import type { SectionAnchorsController } from "./hooks/useSectionAnchors";
import type { SelectionController } from "./hooks/useSelectionState";
import type { Tool } from "./types";
import type { useBoardState } from "./hooks/useBoardState";

export function useBoardLookups({
  board,
  sectionAnchors,
  selectionState,
  tool,
}: {
  readonly board: ReturnType<typeof useBoardState>["board"];
  readonly sectionAnchors: SectionAnchorsController;
  readonly selectionState: SelectionController;
  readonly tool: Tool;
}) {
  const { selection, inkSelection } = selectionState;
  const { anchored, resolvedBoard } = sectionAnchors;

  const frames = useMemo(
    () => new Map(board.cards.map((card) => [card.id, card.frame])),
    [board.cards],
  );
  const selectedCards = useMemo(
    () => board.cards.filter((card) => selection.has(card.id)),
    [board.cards, selection],
  );
  const selectedShapes = useMemo(
    () =>
      anchored.ink.filter(
        (shape) => inkSelection.has(shape.id) && !anchored.hiddenIds.has(shape.id),
      ),
    [anchored, inkSelection],
  );
  const hoverTargetIndex = useMemo(
    () =>
      tool === "arrow" || tool === "line" ? createSnapTargetIndex(snapTargets(resolvedBoard)) : null,
    [resolvedBoard, tool],
  );
  const targets: TargetLookup = useMemo(
    () =>
      targetLookup({
        cards: board.cards,
        ink: anchored.ink,
        frames: board.frames,
        edges: board.edges,
        primitives: board.primitives ?? NO_PRIMITIVES,
      }),
    [board.cards, anchored.ink, board.frames, board.edges, board.primitives],
  );
  const orderedCards = useMemo(
    () => orderCards(board.cards, board.edges),
    [board.cards, board.edges],
  );

  return { frames, selectedCards, selectedShapes, hoverTargetIndex, targets, orderedCards };
}
