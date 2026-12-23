import { useCallback } from "react";
import type { Card } from "../types";
import type { CardInsertionOptions } from "./cardInsertionOptions";

export function useEmbedCards(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
): (raw: string) => void {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, rootRectRef, viewCenter, revealFrame } = cameraController;
  const { setSelection } = selectionState;

  const embedUrl = useCallback(
    async (raw: string) => {
      const { placeEmbedCard } = await import("./embedCardPlacement");
      await placeEmbedCard(options, addLocalCard, raw);
    },
    [
      addLocalCard,
      cameraRef,
      client,
      revealFrame,
      rootRectRef,
      setSelection,
      showToast,
      stateRef,
      viewCenter,
    ],
  );

  return useCallback((raw: string) => void embedUrl(raw), [embedUrl]);
}
