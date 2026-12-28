import { useCallback } from "react";
import { edgeLookFromPrefs } from "../engine/arrowPrefs";
import { phoneInsets } from "../engine/camera";
import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import { edgeId } from "../engine/edgeGeometry";
import { bringToFront } from "../engine/cardMoves";
import type { DiagramGraph } from "../engine/mermaid";
import { containsPoint, unionBoundsOrNull } from "../engine/planeGeometry";
import { propsDrafts } from "../primitives/liveCardFrames";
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

// why: the Card props panel opens on the right and would cover the forked Card.
const PROPS_PANEL_ROOM = 240;
// why: the note is written below the copy, and near the top edge its toolbar would drop down onto the note.
const FORK_NOTE_ROOM = 120;

export interface CardInsertionsController extends AgentRequests, FileDrops {
  readonly connectCards: (from: string, to: string) => void;
  readonly onDialogEmbed: (raw: string) => void;
  readonly placeDiagram: (graph: DiagramGraph) => void;
  readonly placeMermaidCard: (source: string) => void;
  readonly onFork: (cardId: string) => void;
}

export function useCardInsertions(options: CardInsertionOptions): CardInsertionsController {
  const { stateRef, worldRef, cameraController, selectionState, arrowPrefsRef, showToast } = options;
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

  const mediaCards = useMediaCards(options, addLocalCard);
  const textCards = useTextCards(options, addLocalCard);
  const pasteSelection = useSelectionClipboard(options);
  const diagramCards = useDiagramCards(options, textCards.placeTextCard);
  useClipboardPaste(options, {
    ...mediaCards,
    ...textCards,
    ...diagramCards,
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

  const onDialogEmbed = useEmbedCards(options, addLocalCard);
  const agentRequests = useAgentRequests(options);

  const onFork = useCallback(
    (cardId: string) => {
      const boardState = stateRef.current;
      const source = boardState.present().cards.find((card) => card.id === cardId);
      if (!source) return;
      const draft = propsDrafts.get(cardId);
      const tried = draft?.rev === source.rev ? draft : undefined;
      void boardState.client.forkCard(cardId, tried).then((fork) => {
        if (!fork) {
          showToast("Couldn’t fork that card");
          return;
        }
        const panelRoom = draft && !phoneInsets(cameraController.viewport) ? PROPS_PANEL_ROOM : 0;
        const noteRoom = tried ? FORK_NOTE_ROOM : 0;
        const { x, y, w, h } = fork.frame;
        const pair = unionBoundsOrNull([source.frame, { x, y: y - noteRoom, w: w + panelRoom, h: h + 2 * noteRoom }]);
        const view = cameraController.viewportWorld();
        const isInView = pair && containsPoint(view, pair) && containsPoint(view, { x: pair.x + pair.w, y: pair.y + pair.h });
        if (pair && !isInView) cameraController.glideToBounds(pair, undefined, GLIDE_OMEGA_AUTO);
        void boardState.refresh().then(async () => {
          setSelection(new Set([fork.id]));
          if (tried) await (await import("../primitives/forkNote")).showForkNote(worldRef.current, cameraController.liveZoom, fork.id, tried.declaration, tried.values);
        });
      });
    },
    [cameraController, setSelection, showToast, stateRef, worldRef],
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
