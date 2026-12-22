import { useCallback, type ChangeEvent, type DragEvent as ReactDragEvent } from "react";
import { screenToWorld } from "../engine/camera";
import { docFileKind } from "../engine/docCards";
import { snippetId } from "../engine/snippet";
import { droppedImageUrl } from "../engine/floatingCanvas";
import { imageFiles, videoFiles } from "./mediaFiles";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import type { MediaCards } from "./useMediaCards";
import type { TextCards } from "./useTextCards";

export interface FileDrops {
  readonly onDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onImageInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

export function useFileDrops(
  options: CardInsertionOptions,
  { insertImage, insertVideo }: MediaCards,
  { placeTextCard, placeDocCard }: TextCards,
): FileDrops {
  const { readonlyRef, cameraController } = options;
  const { cameraRef, localPoint } = cameraController;

  const onDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.some((type) => ["Files", "text/html", "text/uri-list"].includes(type))) event.preventDefault();
  }, []);

  const onDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (readonlyRef.current) return;
      const images = imageFiles(event.dataTransfer.files);
      const videos = videoFiles(event.dataTransfer.files);
      const docs = [...event.dataTransfer.files].flatMap((file) => {
        const kind = docFileKind(file.name);
        return kind ? [{ file, kind }] : [];
      });
      const dropPoint = screenToWorld(cameraRef.current, localPoint(event));
      if (!images.length && !videos.length && !docs.length) {
        const url = droppedImageUrl(event.dataTransfer);
        if (!url) return;
        const img = document.createElement("template").content.ownerDocument.createElement("img");
        img.referrerPolicy = "no-referrer";
        img.src = url;
        img.style.cssText = "display:block;width:100%;height:auto";
        void placeTextCard({ id: snippetId(), kind: "html", title: new URL(url).hostname + " image", content: img.outerHTML }, dropPoint);
        return;
      }
      images.forEach((file, index) => {
        void insertImage(file, { x: dropPoint.x + index * 24, y: dropPoint.y + index * 24 });
      });
      videos.forEach((video, index) => {
        const offset = (images.length + index) * 24;
        void insertVideo(video.file, video.mimeType, {
          x: dropPoint.x + offset,
          y: dropPoint.y + offset,
        });
      });
      for (const { file, kind } of docs) {
        void file.text().then((text) => placeDocCard(kind, text, file.name, dropPoint));
      }
    },
    [cameraRef, insertImage, insertVideo, localPoint, placeDocCard, placeTextCard, readonlyRef],
  );

  const onImageInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const images = imageFiles(event.currentTarget.files);
      const videos = videoFiles(event.currentTarget.files);
      event.currentTarget.value = "";
      for (const file of images) void insertImage(file);
      for (const video of videos) void insertVideo(video.file, video.mimeType);
    },
    [insertImage, insertVideo],
  );

  return { onDragOver, onDrop, onImageInputChange };
}
