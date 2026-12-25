import { useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { containBox } from "../engine/diveInk";
import type { Card, ImageContent } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { cardImageWorldBox, isOpenableImage } from "../primitives/ImageCard";
import { Icon } from "../primitives/icons";

export function DiveImageStage({
  card,
  image,
  imgRef,
  onLayout,
}: {
  readonly card: Card;
  readonly image: ImageContent | null | undefined;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  readonly onLayout: () => void;
}): ReactElement {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (image === undefined) return <p className="image-pending">Loading {card.title}…</p>;
  if (image === null)
    return (
      <div className="dive-image__frame">
        <p className="image-card__missing">Couldn’t load this image.</p>
      </div>
    );
  const broken = failedUrl === image.url;
  const openable = !broken && isOpenableImage(image.url);
  return (
    <figure className="dive-image">
      <div className="dive-image__frame">
        {broken ? (
          <p className="image-card__missing">Image unavailable — the asset may have been removed.</p>
        ) : (
          <img
            ref={imgRef}
            className="dive-image__img"
            src={image.url}
            alt={image.alt || image.caption || card.title}
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={onLayout}
            onError={() => setFailedUrl(image.url)}
          />
        )}
      </div>
      {(image.caption || openable) && (
        <figcaption className="dive-image__foot">
          <span className="dive-image__caption">{image.caption}</span>
          {openable && (
            <button type="button" className="dive-image__open" onClick={() => window.open(image.url, "_blank", "noopener,noreferrer")}>
              <Icon name="external" size={14} />
              Open full image
            </button>
          )}
        </figcaption>
      )}
    </figure>
  );
}

export type DiveImageLayout = { readonly from: Bounds; readonly to: Bounds };

const unscaledBoxOf = (el: HTMLElement): Bounds => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });

export function useImageLayout(card: Card, isImage: boolean, imgRef: RefObject<HTMLImageElement | null>) {
  const [imageLayout, setImageLayout] = useState<DiveImageLayout | null>(null);
  const measureImage = useCallback((): DiveImageLayout | null => {
    const img = imgRef.current;
    const to = img && img.naturalWidth > 0 ? cardImageWorldBox(card) : null;
    const next = img && to ? { from: containBox(unscaledBoxOf(img), { w: img.naturalWidth, h: img.naturalHeight }), to } : null;
    setImageLayout(next);
    return next;
  }, [card]);
  const measureImageRef = useRef(measureImage);
  measureImageRef.current = measureImage;
  useEffect(() => {
    if (!isImage) return;
    const onResize = (): void => void measureImageRef.current();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [isImage]);
  return { imageLayout, measureImage };
}
