import { useCallback } from "react";
import { parseXUrl } from "../engine/xUrl";
import type { Card, Frame } from "../types";
import { EMBED_PX } from "./newCardFrames";
import { newId } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";

export function useEmbedCards(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
  ingestXUrl: (url: string) => void,
): (raw: string) => void {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, rootRectRef, viewCenter, revealFrame } = cameraController;
  const { setSelection } = selectionState;

  const embedUrl = useCallback(
    async (raw: string) => {
      const xUrl = parseXUrl(raw);
      if (xUrl) {
        ingestXUrl(xUrl);
        return;
      }
      const { embedCardHtml, normalizeEmbedUrl } = await import("../engine/generate");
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
    },
    [
      addLocalCard,
      cameraRef,
      client,
      ingestXUrl,
      revealFrame,
      rootRectRef,
      setSelection,
      showToast,
      stateRef,
      viewCenter,
    ],
  );

  return useCallback((raw: string) => void embedUrl(raw), [embedUrl]);
}
