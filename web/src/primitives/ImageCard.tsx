import { memo, useEffect, useState, type ReactElement } from "react";
import { IconButton } from "./icons";
import { cardRawUrl } from "../engine/server-sync/cardUrls";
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
    let alive = true;
    fetch(cardRawUrl(card))
      .then((res) => (res.ok ? res.json() : null))
      .then((detail: { readonly content?: string } | null) => (detail?.content ? (parseImageContent(detail.content) ?? null) : null))
      .catch(() => null)
      .then((image) => {
        if (alive) setLoaded({ key, image });
      });
    return () => {
      alive = false;
    };
  }, [card.id, card.url, card.rev, card.image, card.kind, key]);
  return card.image ?? (loaded?.key === key ? loaded.image : undefined);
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
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const broken = image != null && failedUrl === image.url;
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
        {image && !broken && isOpenableImage(image.url) && (
          <span className="card-tools">
            <IconButton icon="external" label="Open full image" onClick={() => window.open(image.url, "_blank", "noopener,noreferrer")} />
          </span>
        )}
      </div>
      <div className="card-body card-body--image">
        <div className="image-card__frame">
          {image === undefined && <span className="image-pending">Loading image…</span>}
          {image === null && <span className="image-card__missing">Couldn’t load this image.</span>}
          {image && broken && <span className="image-card__missing">Image unavailable — the asset may have been removed.</span>}
          {image && !broken && isOpenableImage(image.url) && (
            <img className="image-card__img" src={image.url} alt={image.alt || image.caption || card.title} draggable={false} referrerPolicy="no-referrer" onError={() => setFailedUrl(image.url)} />
          )}
        </div>
        {image?.caption && <p className="image-card__caption">{image.caption}</p>}
      </div>
    </div>
  );
});
