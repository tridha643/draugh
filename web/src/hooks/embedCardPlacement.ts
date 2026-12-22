import type { Card, Frame } from "../types";
import { EMBED_PX } from "./newCardFrames";
import { newId } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { embedCardHtml, normalizeEmbedUrl } from "../engine/generate";

export async function placeEmbedCard(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
  raw: string,
): Promise<void> {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, rootRectRef, viewCenter, revealFrame } = cameraController;
  const { setSelection } = selectionState;
  const url = normalizeEmbedUrl(raw);
  if (!url) return;
  const zoom = cameraRef.current.z;
  const rect = rootRectRef.current;
  const width = Math.min(EMBED_PX.w, rect.width * 0.8) / zoom;
  const height = Math.min(EMBED_PX.h, rect.height * 0.7) / zoom;
  const center = viewCenter();
  const frame: Frame = {
    x: center.x - width / 2,
    y: center.y - height / 2,
    w: width,
    h: height,
    heightMode: "fixed",
  };
  revealFrame(frame);
  const title = new URL(url).hostname;
  const html = embedCardHtml(url);
  const id = newId("embed");
  if (!client.online) {
    addLocalCard({ id, kind: "html", title, rev: 1, order: 0, frame, srcdoc: html });
    return;
  }
  const created = await client.createCard(
    id,
    { kind: "html", title, content: html, frame },
    stateRef.current.present().cards.length,
  );
  showToast(created ? `Embedded ${title} · double-click to interact` : "Embed was rejected");
  if (created) {
    await stateRef.current.refresh();
    setSelection(new Set([id]));
  }
}
