import type { CardInsertionOptions } from "./cardInsertionOptions";
import { inkInRegion, regionMark, textToDiagramPrompt, wireframePrompt } from "../engine/generate";
import { notSentText } from "../engine/chrome";
import type { Board } from "../types";
import type { Bounds } from "../../../src/domain/geo";

export function requestDiagram(options: CardInsertionOptions, prompt: string): Promise<void> {
  const { client, cameraController, showToast, stateRef } = options;
  return client
    .postRegionMark(regionMark(textToDiagramPrompt(prompt), cameraController.viewportWorld(), null, []))
    .then((id) => {
      showToast(id ? `Sent diagram request to agent (#${id})` : notSentText(stateRef.current.status, "Offline — diagram request not sent"));
    });
}

export async function requestWireframe(
  { client, showToast, stateRef }: CardInsertionOptions,
  present: Board,
  region: Bounds,
  cardIds: ReadonlySet<string>,
): Promise<void> {
  const ink = inkInRegion(present, region);
  const cardId = cardIds.size === 1 ? ([...cardIds][0] ?? null) : null;
  const id = await client.postRegionMark(
    regionMark(wireframePrompt(region, ink.length), region, cardId, ink),
  );
  showToast(id ? `Sent wireframe to agent (#${id})` : notSentText(stateRef.current.status, "Offline — wireframe not sent"));
}
