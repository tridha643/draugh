import { useCallback } from "react";
import { docCardId } from "../engine/docCards";
import type { DiagramGraph } from "../engine/mermaid";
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
      const { placeDiagramInk } = await import("./diagramPlacement");
      placeDiagramInk(options, graph);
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
