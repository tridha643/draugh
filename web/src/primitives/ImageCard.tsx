import { memo, useEffect, useState, type ReactElement } from "react";
import { IconButton } from "../components/icons";
import { cardRawUrl } from "../engine/server-sync/deskClient";
import { parseImageContent } from "../engine/server-sync/cardContent";
import { isSafeMediaUrl } from "../engine/bridge";
import { containBox } from "../engine/diveInk";
import type { Card, ImageContent } from "../types";
import type { Bounds } from "../../../src/domain/geo";

/** An image card's `{ url, alt, caption? }`: inline when the board carries it, else hydrated from /v1/cards/:id. */
export function useImageContent(card: Card): ImageContent | undefined {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly image: ImageContent | undefined } | null>(null);
  const key = `${card.id}:${card.rev}`;
  useEffect(() => {
    if (card.kind !== "image" || card.image) return;
    let alive = true;
    fetch(cardRawUrl(card))
      .then((res) => (res.ok ? res.json() : null))
      .then((detail: { readonly content?: string } | null) => {
        if (alive && detail?.content) setLoaded({ key, image: parseImageContent(detail.content) });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [card.id, card.url, card.rev, card.image, card.kind, key]);
  return card.image ?? (loaded?.key === key ? loaded.image : undefined);
}

/** True when `url` is a safe `http(s)` or Draugh `/a/` asset URL. */
export const isOpenableImage = (url: string): boolean => isSafeMediaUrl(url);

/**
 * World box of the picture a card paints right now (its `object-fit: contain` area), read from the live card so the
 * chrome and caption heights never have to be guessed; `null` while the card or its image is not on screen.
 */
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

/**
 * Image card: `object-fit: contain` on the 3px card body with an optional caption row underneath; content
 * `{ url, alt, caption? }` hydrates from /v1/cards/:id when not inline. A missing or evicted asset shows a
 * fallback notice instead of a blank frame, and the chrome opens the full asset in a new tab.
 */
export const ImageCard = memo(function ImageCard({ card, rank, selected, dimmed }: ImageCardProps): ReactElement {
  const image = useImageContent(card);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const broken = image !== undefined && failedUrl === image.url;
  const { x, y, w, h } = card.frame;
  return (
    <div
      className="card card--image"
      data-card-id={card.id}
      data-card-kind="image"
      data-selected={selected || undefined}
      data-dim={dimmed}
      data-captioned={image?.caption ? true : undefined}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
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
          {!image && <span className="x-pending">Loading image…</span>}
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
