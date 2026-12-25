import { useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { containBox } from "../engine/diveInk";
import type { Card, ImageContent } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { cardImageWorldBox, isOpenableImage, usePicture } from "../primitives/ImageCard";
import { Icon } from "../primitives/icons";

function DiveImageFoot({ caption, url }: { readonly caption: string | undefined; readonly url: string | undefined }): ReactElement | null {
  const openable = url !== undefined && isOpenableImage(url);
  if (!caption && !openable) return null;
  return (
    <figcaption className="dive-image__foot">
      <span className="dive-image__caption">{caption}</span>
      {openable && (
        <button type="button" className="dive-image__open" onClick={() => window.open(url, "_blank", "noopener,noreferrer")}>
          <Icon name="external" size={14} />
          Open full image
        </button>
      )}
    </figcaption>
  );
}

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
  const { loading, failure, shown, onError } = usePicture(image);
  return (
    <figure className="dive-image">
      <div className="dive-image__frame">
        {loading && <p className="image-pending">Loading {card.title}…</p>}
        {failure && <p className="image-card__missing">{failure}</p>}
        {shown && (
          <img
            ref={imgRef}
            className="dive-image__img"
            src={shown.url}
            alt={shown.alt || shown.caption || card.title}
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={onLayout}
            onError={onError}
          />
        )}
      </div>
      <DiveImageFoot caption={image?.caption} url={shown?.url} />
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
