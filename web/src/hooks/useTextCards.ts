import { useCallback } from "react";
import { docCardId, docTitle, type DocKind } from "../engine/docCards";
import { CARD_SIZE_POLICY } from "../../../src/domain/card-sizing";
import type { Card } from "../types";
import type { CardKind } from "../../../src/domain/board-values";
import type { Point } from "../../../src/domain/geo";
import { findFreeCardFrame, SNIPPET_GAP_PX, SNIPPET_H_PX, SNIPPET_W_PX } from "./newCardFrames";
import type { CardInsertionOptions } from "./cardInsertionOptions";

interface NewTextCard {
  readonly id: string;
  readonly kind: CardKind;
  readonly title: string;
  readonly content: string;
}

export interface TextCards {
  readonly placeTextCard: (card: NewTextCard, at?: Point) => Promise<void>;
  readonly placeDocCard: (
    kind: DocKind,
    content: string,
    fallbackTitle: string,
    at?: Point,
  ) => Promise<void>;
}

export function useTextCards(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
): TextCards {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, viewCenter, revealFrame } = cameraController;
  const { setSelection } = selectionState;

  const placeTextCard = useCallback(
    async (
      card: NewTextCard,
      at?: Point,
    ) => {
      const zoom = cameraRef.current.z;
      const width = (card.kind === "html" ? SNIPPET_W_PX : CARD_SIZE_POLICY[card.kind].w) / zoom;
      const height = SNIPPET_H_PX / zoom;
      const cards = stateRef.current.present().cards;
      const frame = findFreeCardFrame(cards, at ?? viewCenter(), width, height, SNIPPET_GAP_PX / zoom);
      revealFrame(frame);

      if (!client.online) {
        if (card.kind === "html") {
          addLocalCard({
            id: card.id,
            kind: "html",
            title: card.title,
            rev: 1,
            order: 0,
            frame,
            srcdoc: card.content,
          });
        } else {
          showToast("Offline — card not created");
        }
        return;
      }

      const created = await client.createCard(
        card.id,
        { kind: card.kind, title: card.title, content: card.content, frame },
        cards.length,
      );
      showToast(created ? `Pasted ${card.title}` : "Card was rejected");
      if (created) {
        await stateRef.current.refresh();
        setSelection(new Set([card.id]));
      }
    },
    [addLocalCard, cameraRef, client, revealFrame, setSelection, showToast, stateRef, viewCenter],
  );

  const placeDocCard = useCallback(
    (kind: DocKind, content: string, fallbackTitle: string, at?: Point) =>
      placeTextCard(
        { id: docCardId(kind), kind, title: docTitle(kind, content, fallbackTitle), content },
        at,
      ),
    [placeTextCard],
  );

  return { placeTextCard, placeDocCard };
}
