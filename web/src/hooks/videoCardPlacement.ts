import { CARD_SIZE_POLICY } from "../../../src/domain/card-sizing";
import type { Point } from "../../../src/domain/geo";
import { findFreeCardFrame, SNIPPET_GAP_PX } from "./newCardFrames";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { videoCardHtml } from "../engine/generate";

export async function placeVideoCard(
  options: CardInsertionOptions,
  video: { readonly id: string; readonly title: string; readonly uploaded: string },
  at?: Point,
): Promise<void> {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, viewCenter, revealFrame } = cameraController;
  const { id, title, uploaded } = video;
  const content = videoCardHtml(uploaded, title);
  const zoom = cameraRef.current.z;
  const cards = stateRef.current.present().cards;
  const frame = findFreeCardFrame(
    cards,
    at ?? viewCenter(),
    CARD_SIZE_POLICY.html.w / zoom,
    380 / zoom,
    SNIPPET_GAP_PX / zoom,
  );
  revealFrame(frame);
  const created = await client.createCard(
    id,
    { kind: "html", title, content, frame },
    cards.length,
  );
  showToast(created ? `Added ${title}` : "Video card was rejected");
  if (created) {
    await stateRef.current.refresh();
    selectionState.setSelection(new Set([id]));
  }
}
