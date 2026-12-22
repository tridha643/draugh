import { useCallback } from "react";
import { CARD_SIZE_POLICY } from "../../../src/domain/card-sizing";
import type { Card, Frame, ImageContent } from "../types";
import type { Point } from "../../../src/domain/geo";
import { IMAGE_MAX_PX, imageSize, readDataUrl } from "./mediaFiles";
import { findFreeCardFrame, SNIPPET_GAP_PX } from "./newCardFrames";
import { newId } from "./newIds";
import type { CardInsertionOptions } from "./cardInsertionOptions";

export interface MediaCards {
  readonly insertImage: (file: File, at?: Point) => Promise<void>;
  readonly insertVideo: (file: File, mimeType: string, at?: Point) => Promise<void>;
}

export function useMediaCards(
  options: CardInsertionOptions,
  addLocalCard: (card: Card) => void,
): MediaCards {
  const { stateRef, client, cameraController, selectionState, showToast } = options;
  const { cameraRef, viewCenter, revealFrame } = cameraController;
  const { setSelection } = selectionState;

  const insertImage = useCallback(
    async (file: File, at?: Point) => {
      const [uploaded, size] = await Promise.all([client.uploadAsset(file), imageSize(file)]);
      const url = uploaded ?? (await readDataUrl(file));
      const zoom = cameraRef.current.z;
      const scale = Math.min(1, IMAGE_MAX_PX / size.w, IMAGE_MAX_PX / size.h) / zoom;
      const width = size.w * scale;
      const height = size.h * scale;
      const center = at ?? viewCenter();
      const frame: Frame = { x: center.x - width / 2, y: center.y - height / 2, w: width, h: height };
      const image: ImageContent = {
        url,
        alt: file.name || "image",
        naturalWidth: size.w,
        naturalHeight: size.h,
      };
      const id = newId("img");
      const title = file.name || "image";
      addLocalCard({ id, kind: "image", title, rev: 1, order: 0, frame, image });
      const zIndex = stateRef.current.present().cards.filter((card) => card.id !== id).length;
      if (
        uploaded &&
        (await client.createCard(id, { kind: "image", title, content: JSON.stringify(image), frame }, zIndex))
      ) {
        await stateRef.current.refresh();
      }
    },
    [addLocalCard, cameraRef, client, stateRef, viewCenter],
  );

  const insertVideo = useCallback(
    async (file: File, mimeType: string, at?: Point) => {
      if (!client.online) {
        showToast("Offline — video not uploaded");
        return;
      }
      const uploaded = await client.uploadAsset(file, mimeType);
      if (!uploaded) {
        showToast("Couldn't upload video (MP4/WebM/MOV up to 64 MiB)");
        return;
      }
      const title = (file.name.replace(/\.[^.]+$/, "") || "Video").slice(0, 80);
      const id = newId("vid");
      const { videoCardHtml } = await import("../engine/generate");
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
        setSelection(new Set([id]));
      }
    },
    [cameraRef, client, revealFrame, setSelection, showToast, stateRef, viewCenter],
  );

  return { insertImage, insertVideo };
}
