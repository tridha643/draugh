import type { DiagramGraph } from "../engine/mermaid";
import { newId, newSeed } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { diagramToInk } from "../engine/diagramInk";

export function placeDiagramInk(options: CardInsertionOptions, graph: DiagramGraph): void {
  const { stateRef, readonlyRef, cameraController, selectionState, showToast } = options;
  const { cameraRef, viewCenter } = cameraController;
  const { restoreSelectionSnapshot, setEngaged } = selectionState;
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
}
