import { useCallback } from "react";
import { edgeLookFromPrefs } from "../engine/arrowPrefs";
import { edgeId } from "../engine/edgeGeometry";
import { bringToFront } from "../engine/cardMoves";
import type { DiagramGraph } from "../engine/mermaid";
import type { Card } from "../types";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { useAgentRequests, type AgentRequests } from "./useAgentRequests";
import { useClipboardPaste } from "./useClipboardPaste";
import { useDiagramCards } from "./useDiagramCards";
import { useEmbedCards } from "./useEmbedCards";
import { useFileDrops, type FileDrops } from "./useFileDrops";
import { useMediaCards } from "./useMediaCards";
import { useSelectionClipboard } from "./useSelectionClipboard";
import { useTextCards } from "./useTextCards";
import { useXPostCards } from "./useXPostCards";

export interface CardInsertionsController extends AgentRequests, FileDrops {
  readonly connectCards: (from: string, to: string) => void;
  readonly onDialogEmbed: (raw: string) => void;
  readonly placeDiagram: (graph: DiagramGraph) => void;
  readonly placeMermaidCard: (source: string) => void;
  readonly onFork: (cardId: string) => void;
}

export function useCardInsertions(options: CardInsertionOptions): CardInsertionsController {
  const { stateRef, selectionState, arrowPrefsRef, showToast } = options;
  const { setSelection } = selectionState;

  const addLocalCard = useCallback(
    (card: Card) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      boardState.commitBoard(
        bringToFront({ ...present, cards: [...present.cards, card] }, new Set([card.id])),
      );
    },
    [stateRef],
  );

  const ingestXUrl = useXPostCards(options, addLocalCard);
  const mediaCards = useMediaCards(options, addLocalCard);
  const textCards = useTextCards(options, addLocalCard);
  const pasteSelection = useSelectionClipboard(options);
  const diagramCards = useDiagramCards(options, textCards.placeTextCard);
  useClipboardPaste(options, {
    ...mediaCards,
    ...textCards,
    ...diagramCards,
    ingestXUrl,
    pasteSelection,
  });

  const connectCards = useCallback(
    (from: string, to: string) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      if (present.edges.some((edge) => edge.from === from && edge.to === to)) {
        showToast("Already connected");
        return;
      }
      const next = {
        ...present,
        edges: [
          ...present.edges,
          { id: edgeId(from, to), from, to, ...edgeLookFromPrefs(arrowPrefsRef.current) },
        ],
      };
      boardState.commitBoard(next);
      void boardState.client.patchIncomingEdges(to, next.edges);
    },
    [arrowPrefsRef, showToast, stateRef],
  );

  const onDialogEmbed = useEmbedCards(options, addLocalCard, ingestXUrl);
  const agentRequests = useAgentRequests(options);

  const onFork = useCallback(
    (cardId: string) => {
      const boardState = stateRef.current;
      void boardState.client.forkCard(cardId).then((newCardId) => {
        if (!newCardId) {
          showToast("Couldn’t fork that card");
          return;
        }
        void boardState.refresh().then(() => setSelection(new Set([newCardId])));
      });
    },
    [setSelection, showToast, stateRef],
  );

  const fileDrops = useFileDrops(options, mediaCards, textCards);

  return {
    ...diagramCards,
    ...agentRequests,
    ...fileDrops,
    connectCards,
    onDialogEmbed,
    onFork,
  };
}
