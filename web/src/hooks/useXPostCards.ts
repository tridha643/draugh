import { useCallback } from "react";
import { xUrlParts } from "../engine/xUrl";
import type { Card } from "../types";
import { SERVER_X_CARD_SLOT } from "./newCardFrames";
import { newId } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";

export function useXPostCards(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
): (url: string) => void {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { revealFrame } = cameraController;
  const { setSelection } = selectionState;

  return useCallback(
    (url: string) => {
      const boardState = stateRef.current;
      const parts = xUrlParts(url);
      const existingCards = boardState.present().cards.filter((card) => !card.transient);
      const rightmostX =
        existingCards.length === 0
          ? null
          : Math.max(...existingCards.map((card) => card.frame.x + card.frame.w));
      const { w, h, gap } = SERVER_X_CARD_SLOT;
      const frame = rightmostX === null ? { x: 60, y: 60, w, h } : { x: rightmostX + gap, y: 40, w, h };
      const pendingId = newId("x-pending");
      const handle = parts?.handle ?? "x";
      const placeholder: Card = {
        id: pendingId,
        transient: true,
        kind: "x-post",
        title: `x.com/${handle}`,
        rev: 0,
        order: 0,
        frame,
        x: { url, author: { name: handle, handle }, text: "", mediaUrls: [], pending: client.online },
      };
      revealFrame(frame);
      if (!client.online) {
        addLocalCard(placeholder);
        return;
      }
      boardState.addTransientCard(placeholder);
      void client.ingestX(url).then(async (ids) => {
        if (ids) await boardState.refresh();
        if (boardState.present().cards.some((card) => card.id === pendingId && card.transient)) {
          boardState.deleteCards(new Set([pendingId]));
        }
        if (!ids) showToast("Couldn't fetch that x.com post");
        else if (ids[0]) setSelection(new Set([ids[0]]));
      });
    },
    [addLocalCard, client, revealFrame, setSelection, showToast, stateRef],
  );
}
