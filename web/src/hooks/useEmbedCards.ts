import { useCallback } from "react";
import { parseXUrl } from "../engine/xUrl";
import type { Card } from "../types";
import type { CardInsertionOptions } from "./cardInsertionOptions";

export function useEmbedCards(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
  ingestXUrl: (url: string) => void,
): (raw: string) => void {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, rootRectRef, viewCenter, revealFrame } = cameraController;
  const { setSelection } = selectionState;

  const embedUrl = useCallback(
    async (raw: string) => {
      const xUrl = parseXUrl(raw);
      if (xUrl) {
        ingestXUrl(xUrl);
        return;
      }
      const { placeEmbedCard } = await import("./embedCardPlacement");
      await placeEmbedCard(options, addLocalCard, raw);
    },
    [
      addLocalCard,
      cameraRef,
      client,
      ingestXUrl,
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
