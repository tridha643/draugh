import { useCallback } from "react";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import type { RegionMark } from "../engine/generate";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import type { CardInsertionOptions } from "./cardInsertionOptions";

export interface AgentRequests {
  readonly onDialogSend: (prompt: string) => void;
  readonly sendSelectionRequest: (request: RegionMark) => Promise<boolean>;
  readonly sendWireframe: () => Promise<void>;
}

export function useAgentRequests(options: CardInsertionOptions): AgentRequests {
  const { stateRef, readonlyRef, client, cameraController, selectionState, showToast } = options;
  const { viewportWorld } = cameraController;
  const { selectionRef } = selectionState;

  const onDialogSend = useCallback(
    (prompt: string) => {
      void import("../engine/generate").then(({ regionMark, textToDiagramPrompt }) =>
        client
          .postRegionMark(regionMark(textToDiagramPrompt(prompt), viewportWorld(), null, []))
          .then((id) => {
            showToast(id ? `Sent diagram request to agent (#${id})` : "Offline — diagram request not sent");
          }),
      );
    },
    [client, showToast, viewportWorld],
  );

  const sendSelectionRequest = useCallback(async (request: RegionMark) => {
    if (readonlyRef.current) return false;
    const id = await client.postRegionMark(request);
    if (!id) {
      showToast("Couldn’t save the request. Try again.");
      return false;
    }
    const sent = await client.submitFeedback({ markIds: [id] });
    await stateRef.current.refresh();
    showToast(sent?.markIds.includes(id) ? `Submitted request (#${id})` : `Saved #${id}. Use its Send button to retry.`);
    return true;
  }, [client, readonlyRef, showToast, stateRef]);

  const sendWireframe = useCallback(async () => {
    const { selection: cardIds, inkSelection: inkIds, selectedFrame: frameId } = selectionRef.current;
    const present = stateRef.current.present();
    const frame = present.frames.find((candidate) => candidate.id === frameId);
    const pickedBounds = [
      ...present.cards.filter((card) => cardIds.has(card.id)).map((card) => card.frame),
      ...present.ink.filter((shape) => inkIds.has(shape.id)).map(inkShapeBounds),
    ];
    const region = frame ?? unionBoundsOrNull(pickedBounds) ?? viewportWorld();
    const { inkInRegion, regionMark, wireframePrompt } = await import("../engine/generate");
    const ink = inkInRegion(present, region);
    const cardId = cardIds.size === 1 ? ([...cardIds][0] ?? null) : null;
    const id = await client.postRegionMark(
      regionMark(wireframePrompt(region, ink.length), region, cardId, ink),
    );
    showToast(id ? `Sent wireframe to agent (#${id})` : "Offline — wireframe not sent");
  }, [client, selectionRef, showToast, stateRef, viewportWorld]);

  return { onDialogSend, sendSelectionRequest, sendWireframe };
}
