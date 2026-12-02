import { memo, useEffect, useState, type ReactElement } from "react";
import { cardRawUrl, toImage } from "../engine/boardSync";
import type { Card, ImageContent } from "../types";

interface ImageCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly dimmed?: "branch" | "search";
}

/** Image card: `object-fit: contain` on the 3px card body; content `{ url, alt }` hydrates from /v1/cards/:id when not inline. */
export const ImageCard = memo(function ImageCard({ card, rank, selected, dimmed }: ImageCardProps): ReactElement {
  const [loaded, setLoaded] = useState<ImageContent | undefined>(undefined);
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
  const { x, y, w, h } = card.frame;
  return (
    <div
      className="card card--image"
      data-card-id={card.id}
      data-card-kind="image"
      data-selected={selected || undefined}
      data-dim={dimmed}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
    >
      <div className="card-chrome">
        <span className="card-label">
          <span className="card-title">{card.title}</span>
        </span>
      </div>
      <div className="card-body card-body--image">
        {image ? <img className="image-card__img" src={image.url} alt={image.alt} draggable={false} /> : <span className="x-pending">Loading image…</span>}
      </div>
    </div>
  );
});
