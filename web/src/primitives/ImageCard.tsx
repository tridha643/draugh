import { memo, useEffect, useState, type ReactElement } from "react";
import { IconButton } from "../components/icons";
import { cardRawUrl, toImage } from "../engine/boardSync";
import type { Card, ImageContent } from "../types";

/** Only web and Draugh asset URLs open in a new tab, so card content can never launch a `javascript:` URL. */
const OPENABLE_RE = /^(?:https?:\/\/|\/a\/)/;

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
  const [loaded, setLoaded] = useState<ImageContent | undefined>(undefined);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    if (card.image) return;
    let alive = true;
    fetch(cardRawUrl(card))
      .then((res) => (res.ok ? res.json() : null))
      .then((detail: { readonly content?: string } | null) => {
        if (alive && detail?.content) setLoaded(toImage(JSON.parse(detail.content) as unknown));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [card.id, card.url, card.rev, card.image]);

  const image = card.image ?? loaded;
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
        {image && !broken && OPENABLE_RE.test(image.url) && (
          <span className="card-tools">
            <IconButton icon="external" label="Open full image" onClick={() => window.open(image.url, "_blank", "noopener,noreferrer")} />
          </span>
        )}
      </div>
      <div className="card-body card-body--image">
        <div className="image-card__frame">
          {!image && <span className="x-pending">Loading image…</span>}
          {image && broken && <span className="image-card__missing">Image unavailable — the asset may have been removed.</span>}
          {image && !broken && (
            <img className="image-card__img" src={image.url} alt={image.alt || image.caption || card.title} draggable={false} onError={() => setFailedUrl(image.url)} />
          )}
        </div>
        {image?.caption && <p className="image-card__caption">{image.caption}</p>}
      </div>
    </div>
  );
});
