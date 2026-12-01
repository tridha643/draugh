import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { toXPost } from "../engine/boardSync";
import { isSafeHref } from "../engine/bridge";
import type { Card, XAuthor, XPost } from "../types";
import { IconButton } from "../components/icons";

const X_URL = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}\/(?:status|article)|i\/(?:web\/status|article))\/(\d{5,25})/;

/** Returns a normalized x.com URL when the pasted text is an X post or article link. */
export function parseXUrl(text: string): string | null {
  const match = X_URL.exec(text.trim());
  return match ? match[0].replace(/^http:/, "https:").replace(/twitter\.com|mobile\.x\.com|www\.x\.com/, "x.com") : null;
}

function isEditable(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  return !!el && (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");
}

/** Global ⌘V: pasting an x.com link anywhere on the floor ingests it via POST /v1/ingest/x. */
export function useXPasteIngest(onUrl: (url: string) => void): void {
  const ref = useRef(onUrl);
  ref.current = onUrl;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      if (isEditable(e.target)) return;
      const url = parseXUrl(e.clipboardData?.getData("text/plain") ?? "");
      if (!url) return;
      e.preventDefault();
      ref.current(url);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
}

function Byline({ author, small = false }: { author: XAuthor; small?: boolean }): ReactElement {
  return (
    <div className={`x-byline${small ? " x-byline--small" : ""}`}>
      {author.avatarUrl ? (
        <img className="x-avatar" src={author.avatarUrl} alt="" draggable={false} />
      ) : (
        <span className="x-avatar x-avatar--blank" aria-hidden="true">
          {author.name.slice(0, 1)}
        </span>
      )}
      <span className="x-name">{author.name}</span>
      <span className="x-handle">@{author.handle}</span>
    </div>
  );
}

const formatDate = (iso?: string): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

interface XPostCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
}

/** Native X post / X Article card: no embed, no third-party script, just the hydrated words. */
export const XPostCard = memo(function XPostCard({ card, rank, selected }: XPostCardProps): ReactElement {
  const [loaded, setLoaded] = useState<XPost | undefined>(undefined);
  useEffect(() => {
    if (card.x) return;
    let alive = true;
    fetch(`/v1/cards/${encodeURIComponent(card.id)}?raw=1`)
      .then((res) => (res.ok ? res.json() : null))
      .then((detail: { readonly content?: string } | null) => {
        if (!alive || !detail?.content) return;
        const parsed = toXPost(JSON.parse(detail.content) as unknown);
        if (parsed) setLoaded(parsed);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [card.id, card.rev, card.x]);
  const post = card.x ?? loaded;
  const { x, y, w, h } = card.frame;
  const date = formatDate(post?.createdAt);
  const href = post && isSafeHref(post.url) ? post.url : null;
  return (
    <div className="card card--x" data-card-id={card.id} data-selected={selected || undefined} style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}>
      <div className="card-chrome">
        <span className="card-label">{post ? `x.com/${post.author.handle}` : card.title}</span>
        <span className="card-tools">{href && <IconButton icon="external" label="Open on x.com" onClick={() => window.open(href, "_blank", "noopener,noreferrer")} />}</span>
      </div>
      <article className="card-body x-post">
        {post ? (
          <>
            <Byline author={post.author} />
            {post.article && (
              <div className="x-article">
                <span className="x-badge">Article</span>
                <p className="x-article__title">{post.article.title}</p>
                <p className="x-article__excerpt">{post.article.excerpt}</p>
              </div>
            )}
            {post.text && <p className="x-text">{post.text}</p>}
            {post.quote && (
              <blockquote className="x-quote">
                <Byline author={post.quote.author} small />
                <p>{post.quote.text}</p>
              </blockquote>
            )}
            {date && <time className="x-date">{date}</time>}
          </>
        ) : (
          <p className="x-pending">Hydrating {card.title}…</p>
        )}
      </article>
    </div>
  );
});
