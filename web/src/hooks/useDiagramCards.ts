import { useCallback } from "react";
import { docCardId } from "../engine/docCards";
import type { DiagramGraph } from "../engine/mermaid";
import { newId, newSeed } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import type { TextCards } from "./useTextCards";

export interface DiagramCards {
  readonly placeDiagram: (graph: DiagramGraph) => Promise<void>;
  readonly placeMermaidCard: (source: string) => Promise<void>;
}

export function useDiagramCards(
  options: CardInsertionOptions,
  placeTextCard: TextCards["placeTextCard"],
): DiagramCards {
  const { stateRef, readonlyRef, cameraController, selectionState, showToast } = options;
  const { cameraRef, viewCenter } = cameraController;
  const { restoreSelectionSnapshot, setEngaged } = selectionState;

  const placeDiagram = useCallback(
    async (graph: DiagramGraph) => {
      const { diagramToInk } = await import("../engine/diagramInk");
      const boardState = stateRef.current;
      const present = boardState.present();
      const ink = diagramToInk(
        graph,
        viewCenter(),
        { id: () => newId("ink"), seed: newSeed },
        1 / cameraRef.current.z,
      );
      if (readonlyRef.current) return;
      boardState.commitBoard({ ...present, ink: [...present.ink, ...ink] });
      setEngaged(null);
      restoreSelectionSnapshot({ cards: new Set(), ink: new Set(ink.map((s) => s.id)), notes: new Set(), edge: null, frame: null });
      showToast(`Placed ${graph.nodes.length} nodes · ${graph.edges.length} edges`);
    },
    [cameraRef, readonlyRef, restoreSelectionSnapshot, setEngaged, showToast, stateRef, viewCenter],
  );

  const placeMermaidCard = useCallback(
    async (source: string) => {
      const { mermaidCardMarkdown } = await import("../engine/mermaid");
      if (readonlyRef.current) return;
      await placeTextCard({
        id: docCardId("md"),
        kind: "md",
        title: "Mermaid diagram",
        content: mermaidCardMarkdown(source),
      });
    },
    [placeTextCard, readonlyRef],
  );

  return { placeDiagram, placeMermaidCard };
}
