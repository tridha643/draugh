import { memo, useEffect, useState, type ReactElement } from "react";
import { toXPost } from "../engine/boardSync";
import { isSafeHref } from "../engine/bridge";
import { parseMarkdown, type Block, type Inline } from "../engine/markdown";
import type { Card, XAuthor, XPost } from "../types";
import { IconButton } from "../components/icons";

const X_URL = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}\/(?:status|article)|i\/(?:web\/status|article))\/(\d{5,25})/;

/** Returns a normalized x.com URL when the pasted text is an X post or article link. */
export function parseXUrl(text: string): string | null {
  const match = X_URL.exec(text.trim());
  return match ? match[0].replace(/^http:/, "https:").replace(/twitter\.com|mobile\.x\.com|www\.x\.com/, "x.com") : null;
}

/** `x.com/<handle>/status/<id>` → `{ handle, id }` for the optimistic paste card. */
export function xUrlParts(url: string): { readonly handle: string; readonly id: string } | null {
  const m = /x\.com\/([A-Za-z0-9_]{1,15})\/(?:status|article)\/(\d+)/.exec(url) ?? /x\.com\/i\/(?:web\/status|article)\/(\d+)/.exec(url);
  if (!m) return null;
  return m.length === 3 ? { handle: m[1] ?? "x", id: m[2] ?? "" } : { handle: "x", id: m[1] ?? "" };
}

/** The hydrated post: inline on the card when present, else fetched once from `GET /v1/cards/:id?raw=1`. */
export function useXPost(card: Card): XPost | undefined {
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
  return card.x ?? loaded;
}

function Byline({ author, small = false }: { author: XAuthor; small?: boolean }): ReactElement {
  return (
    <div className={`x-byline${small ? " x-byline--small" : ""}`}>
      {author.avatarUrl ? (
        <img className="x-avatar" src={author.avatarUrl} alt="" draggable={false} />
      ) : (
        <span className="x-avatar x-avatar--blank" aria-hidden="true">
          {(author.name || author.handle || "x").slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="x-name">{author.name || author.handle}</span>
      <span className="x-handle">@{author.handle}</span>
    </div>
  );
}

const formatDate = (iso?: string): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

function InlineText({ inline }: { readonly inline: readonly Inline[] }): ReactElement {
  return (
    <>
      {inline.map((part, i) => {
        if (part.kind === "strong") return <strong key={i}>{part.text}</strong>;
        if (part.kind === "em") return <em key={i}>{part.text}</em>;
        if (part.kind === "code") return <code key={i}>{part.text}</code>;
        if (part.kind === "link")
          return (
            <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
              {part.text}
            </a>
          );
        return <span key={i}>{part.text}</span>;
      })}
    </>
  );
}

/** Article headings sit under the card's own title, so `#` renders as `h2`. */
const HEADING_TAGS = { 1: "h2", 2: "h3", 3: "h4" } as const;

function MarkdownBlock({ block }: { readonly block: Block }): ReactElement {
  switch (block.kind) {
    case "heading": {
      const H = HEADING_TAGS[block.level];
      return (
        <H className="x-md__heading">
          <InlineText inline={block.inline} />
        </H>
      );
    }
    case "quote":
      return (
        <blockquote className="x-md__quote">
          <InlineText inline={block.inline} />
        </blockquote>
      );
    case "list": {
      const L = block.ordered ? "ol" : "ul";
      return (
        <L className="x-md__list">
          {block.items.map((item, i) => (
            <li key={i}>
              <InlineText inline={item} />
            </li>
          ))}
        </L>
      );
    }
    case "code":
      return <pre className="x-md__code">{block.text}</pre>;
    case "image":
      return <img className="x-md__image" src={block.src} alt={block.alt} loading="lazy" draggable={false} />;
    case "rule":
      return <hr className="x-md__rule" />;
    default:
      return (
        <p className="x-md__p">
          <InlineText inline={block.inline} />
        </p>
      );
  }
}

/** Full X Article body as safe React text: headings, lists, quotes, code, images, links. */
export const XArticleMarkdown = memo(function XArticleMarkdown({ markdown }: { readonly markdown: string }): ReactElement {
  const blocks = parseMarkdown(markdown);
  return (
    <div className="x-md">
      {blocks.map((b, i) => (
        <MarkdownBlock key={i} block={b} />
      ))}
    </div>
  );
});

/** Native reader: byline, text with line breaks, media grid, quote, and the article (excerpt, or full body when `full`). */
export function XReader({ post, full = false }: { readonly post: XPost; readonly full?: boolean }): ReactElement {
  const date = formatDate(post.createdAt);
  const media = post.mediaUrls.filter(isSafeHref).slice(0, 4);
  const article = post.article;
  return (
    <div className="x-reader" data-full={full || undefined}>
      <Byline author={post.author} />
      {post.text && <p className="x-text">{post.text}</p>}
      {media.length > 0 && (
        <div className="x-media" data-count={media.length}>
          {media.map((src) => (
            <img key={src} src={src} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" />
          ))}
        </div>
      )}
      {post.quote && (
        <blockquote className="x-quote">
          <Byline author={post.quote.author} small />
          <p>{post.quote.text}</p>
        </blockquote>
      )}
      {article && (
        <div className="x-article">
          <span className="x-badge">Article</span>
          <p className="x-article__title">{article.title}</p>
          {full && article.markdown ? <XArticleMarkdown markdown={article.markdown} /> : <p className="x-article__excerpt">{article.excerpt}</p>}
        </div>
      )}
      {date && <time className="x-date">{date}</time>}
    </div>
  );
}

function pendingLabel(card: Card, post: XPost | undefined): string {
  if (post?.pending) return `Fetching ${post.url.replace(/^https:\/\//, "")}…`;
  return `Hydrating ${card.title}…`;
}

interface XPostCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly onExpand?: (id: string) => void;
}

/** Native X post card: the signed-in 2× X.com shot by default, or the hydrated reader text. No embed, no third-party script. */
export const XPostCard = memo(function XPostCard({ card, rank, selected, onExpand }: XPostCardProps): ReactElement {
  const post = useXPost(card);
  const [mode, setMode] = useState<"shot" | "reader">("shot");
  const [shotFailed, setShotFailed] = useState(false);
  const { x, y, w, h } = card.frame;
  const href = post && !post.pending && isSafeHref(post.url) ? post.url : null;
  const shot = !shotFailed ? post?.snapshot : undefined;
  const showShot = shot !== undefined && mode === "shot";
  const pending = post?.pending === true;
  return (
    <div
      className="card card--x"
      data-card-id={card.id}
      data-selected={selected || undefined}
      data-pending={pending || undefined}
      data-x-mode={showShot ? "shot" : "reader"}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
    >
      <div className="card-chrome">
        <span className="card-label">{post && !pending ? `x.com/${post.author.handle}` : card.title}</span>
        {!pending && (
          <span className="card-tools">
            {shot && (
              <IconButton
                icon={showShot ? "reader" : "image"}
                label={showShot ? "Show reader text" : "Show X snapshot"}
                onClick={() => setMode((m) => (m === "shot" ? "reader" : "shot"))}
              />
            )}
            {onExpand && post && <IconButton icon="expand" label="Deep dive" onClick={() => onExpand(card.id)} />}
            {href && <IconButton icon="external" label="Open on x.com" onClick={() => window.open(href, "_blank", "noopener,noreferrer")} />}
          </span>
        )}
      </div>
      <article className="card-body x-post">
        {showShot && <img className="x-shot" src={shot.url} alt={`X post by @${post?.author.handle ?? "x"}`} draggable={false} onError={() => setShotFailed(true)} />}
        {!showShot && post && !pending && <XReader post={post} />}
        {!showShot && (pending || !post) && <p className="x-pending">{pendingLabel(card, post)}</p>}
      </article>
    </div>
  );
});
