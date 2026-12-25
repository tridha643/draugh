import { memo, useEffect, useState, type ReactElement } from "react";
import { IconButton } from "./icons";
import { cardRawUrl } from "../engine/server-sync/cardUrls";
import { fetchWithRetry, MAX_RETRIES, retryDelay } from "../engine/server-sync/fetchWithRetry";
import { parseImageContent } from "../engine/server-sync/cardContent";
import { isSafeMediaUrl } from "../engine/safeLinks";
import { containBox } from "../engine/diveInk";
import type { Card, ImageContent } from "../types";
import type { Bounds } from "../../../src/domain/geo";

export function useImageContent(card: Card): ImageContent | null | undefined {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly image: ImageContent | null } | null>(null);
  const key = `${card.id}:${card.rev}`;
  useEffect(() => {
    if (card.kind !== "image" || card.image) return;
    const controller = new AbortController();
    fetchWithRetry(cardRawUrl(card), controller.signal)
      .then((res) => res?.json())
      .then((detail?: { readonly content?: string }) => (detail?.content ? (parseImageContent(detail.content) ?? null) : null))
      .catch(() => null)
      .then((image) => {
        if (!controller.signal.aborted) setLoaded({ key, image });
      });
    return () => controller.abort();
  }, [card.id, card.url, card.rev, card.image, card.kind, key]);
  return card.image ?? (loaded?.key === key ? loaded.image : undefined);
}

function failureText(image: ImageContent | null | undefined, broken: boolean): string | null {
  if (image === null) return "Couldn’t load this image.";
  return broken ? "Image unavailable — the asset may have been removed." : null;
}

export function usePicture(image: ImageContent | null | undefined) {
  const url = image?.url;
  const [last, setLast] = useState({ url, failures: 0, waiting: false });
  const { failures, waiting } = last.url === url ? last : { failures: 0, waiting: false };
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLast({ url, failures, waiting: false }), retryDelay(failures));
    return () => clearTimeout(timer);
  }, [url, failures, waiting]);
  const failure = failureText(image, !waiting && failures > MAX_RETRIES);
  return {
    loading: image === undefined || waiting,
    failure,
    shown: waiting || failure !== null ? null : image,
    onError: () => setLast({ url, failures: failures + 1, waiting: failures < MAX_RETRIES }),
  };
}

export const isOpenableImage = (url: string): boolean => isSafeMediaUrl(url);

export function cardImageWorldBox(card: Pick<Card, "id" | "frame">): Bounds | null {
  const el = document.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(card.id)}"]`);
  const img = el?.querySelector<HTMLImageElement>(".image-card__img");
  const outer = el?.getBoundingClientRect();
  const inner = img?.getBoundingClientRect();
  if (!img || !outer || !inner || outer.width <= 0 || inner.width <= 0) return null;
  const z = outer.width / card.frame.w;
  const box = { x: card.frame.x + (inner.left - outer.left) / z, y: card.frame.y + (inner.top - outer.top) / z, w: inner.width / z, h: inner.height / z };
  return containBox(box, { w: img.naturalWidth, h: img.naturalHeight });
}

interface ImageCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly dimmed?: "branch" | "search";
}

export const ImageCard = memo(function ImageCard({ card, rank, selected, dimmed }: ImageCardProps): ReactElement {
  const image = useImageContent(card);
  const { loading, failure, shown, onError } = usePicture(image);
  const openable = shown && isOpenableImage(shown.url) ? shown : null;
  const { x, y, w, h } = card.frame;
  return (
    <div
      className="card card--image"
      data-card-id={card.id}
      data-card-kind="image"
      data-selected={selected || undefined}
      data-dim={dimmed}
      data-captioned={image?.caption ? true : undefined}
      style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h, zIndex: rank }}
    >
      <div className="card-chrome">
        <span className="card-label">
          <span className="card-title">{card.title}</span>
        </span>
        {openable && (
          <span className="card-tools">
            <IconButton icon="external" label="Open full image" onClick={() => window.open(openable.url, "_blank", "noopener,noreferrer")} />
          </span>
        )}
      </div>
      <div className="card-body card-body--image">
        <div className="image-card__frame">
          {loading && <span className="image-pending">Loading image…</span>}
          {failure && <span className="image-card__missing">{failure}</span>}
          {openable && (
            <img className="image-card__img" src={openable.url} alt={openable.alt || openable.caption || card.title} draggable={false} referrerPolicy="no-referrer" onError={onError} />
          )}
        </div>
        {image?.caption && <p className="image-card__caption">{image.caption}</p>}
      </div>
    </div>
  );
});
