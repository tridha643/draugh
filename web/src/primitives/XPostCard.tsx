import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { cardRawUrl, toXPost } from "../engine/boardSync";
import { isSafeHref, isSafeMediaUrl } from "../engine/bridge";
import { parseMarkdown, type Block, type Inline } from "../engine/markdown";
import { isAutoHeight } from "../engine/sizing";
import type { Card, XAuthor, XMedia, XPost } from "../types";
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
    fetch(cardRawUrl(card))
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
  }, [card.id, card.url, card.rev, card.x]);
  return card.x ?? loaded;
}

function Byline({ author, small = false }: { author: XAuthor; small?: boolean }): ReactElement {
  const safeAvatar = author.avatarUrl && isSafeMediaUrl(author.avatarUrl) ? author.avatarUrl : undefined;
  return (
    <div className={`x-byline${small ? " x-byline--small" : ""}`}>
      {safeAvatar ? (
        <img className="x-avatar" src={safeAvatar} alt="" draggable={false} referrerPolicy="no-referrer" />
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
      return isSafeMediaUrl(block.src) ? (
        <img className="x-md__image" src={block.src} alt={block.alt} loading="lazy" draggable={false} referrerPolicy="no-referrer" />
      ) : (
        <span />
      );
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

/** Still images for the reader grid: photos and video posters, never a raw mp4 URL in an `<img>`. */
export function readerImages(post: XPost): string[] {
  if (post.media) return post.media.flatMap((m) => (m.type === "photo" ? [m.url] : m.poster ? [m.poster] : []));
  return post.mediaUrls.filter((u) => !/\.(?:mp4|m3u8)(?:\?|$)/i.test(u));
}

/** Native reader: byline, text with line breaks, media grid, quote, and the article (excerpt, or full body when `full`). */
export function XReader({ post, full = false }: { readonly post: XPost; readonly full?: boolean }): ReactElement {
  const date = formatDate(post.createdAt);
  const media = readerImages(post).filter(isSafeHref).slice(0, 4);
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
  /** Reader-mode content height for an `auto` card, so it grows and shrinks with the post. */
  readonly onContentHeight?: (id: string, h: number) => void;
  readonly dimmed?: "branch" | "search";
}

/** Native X post card: the signed-in 2× X.com shot by default, or the hydrated reader text. No embed, no third-party script. */
type XMode = "video" | "shot" | "reader";

const MODE_BUTTONS: ReadonlyArray<{ readonly mode: XMode; readonly icon: "play" | "image" | "reader"; readonly label: string }> = [
  { mode: "video", icon: "play", label: "Video player" },
  { mode: "shot", icon: "image", label: "2× X snapshot" },
  { mode: "reader", icon: "reader", label: "Reader text" },
];

/** Modes this post can show, best first: native video, then the 2× shot, then reader text. */
export function availableXModes(post: XPost | undefined, shotOk: boolean): XMode[] {
  if (!post || post.pending) return ["reader"];
  const modes: XMode[] = [];
  if (post.media?.some((m) => m.type === "video")) modes.push("video");
  if (post.snapshot && shotOk) modes.push("shot");
  modes.push("reader");
  return modes;
}

/** Native `<video>`: only interactive once the card is selected, so a first press still drags the card. */
function XVideo({ media, interactive }: { readonly media: XMedia; readonly interactive: boolean }): ReactElement {
  return (
    <video
      className="x-video"
      controls
      playsInline
      preload="metadata"
      poster={media.poster}
      src={media.url}
      onPointerDown={interactive ? (e) => e.stopPropagation() : undefined}
    />
  );
}

/**
 * Reports the reader's natural height (plus the article's padding) while the card is `auto` in reader mode.
 * Layout px, not `getBoundingClientRect`, so the camera's zoom never skews the measure.
 */
function useReaderHeight(card: Card, active: boolean, onContentHeight: XPostCardProps["onContentHeight"]) {
  const bodyRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    const reader = body?.querySelector<HTMLElement>(".x-reader");
    if (!active || !body || !reader || !onContentHeight) return;
    const measure = (): void => {
      const style = getComputedStyle(body);
      onContentHeight(card.id, reader.offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(reader);
    measure();
    return () => observer.disconnect();
  }, [active, card.id, card.frame.w, card.frame.h, onContentHeight]);
  return bodyRef;
}

export const XPostCard = memo(function XPostCard({ card, rank, selected, onExpand, onContentHeight, dimmed }: XPostCardProps): ReactElement {
  const post = useXPost(card);
  const [picked, setPicked] = useState<XMode | null>(null);
  const [shotFailed, setShotFailed] = useState(false);
  const { x, y, w, h } = card.frame;
  const href = post && !post.pending && isSafeHref(post.url) ? post.url : null;
  const modes = availableXModes(post, !shotFailed);
  const mode = picked !== null && modes.includes(picked) ? picked : (modes[0] ?? "reader");
  const video = post?.media?.find((m) => m.type === "video");
  const shot = post?.snapshot;
  const showShot = mode === "shot" && shot !== undefined;
  const showVideo = mode === "video" && video !== undefined;
  const pending = post?.pending === true;
  const autoReader = mode === "reader" && post !== undefined && !pending && isAutoHeight(card);
  const bodyRef = useReaderHeight(card, autoReader, onContentHeight);
  return (
    <div
      className="card card--x"
      data-card-id={card.id}
      data-selected={selected || undefined}
      data-pending={pending || undefined}
      data-x-mode={mode}
      data-auto-height={autoReader || undefined}
      data-dim={dimmed}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
    >
      <div className="card-chrome">
        <span className="card-label">
          <span className="card-title">{post && !pending ? `x.com/${post.author.handle}` : card.title}</span>
        </span>
        {!pending && (
          <span className="card-tools">
            {modes.length > 1 &&
              MODE_BUTTONS.filter((b) => modes.includes(b.mode)).map((b) => (
                <IconButton key={b.mode} icon={b.icon} label={b.label} active={mode === b.mode} onClick={() => setPicked(b.mode)} />
              ))}
            {onExpand && post && <IconButton icon="expand" label="Deep dive" onClick={() => onExpand(card.id)} />}
            {href && <IconButton icon="external" label="Open on x.com" onClick={() => window.open(href, "_blank", "noopener,noreferrer")} />}
          </span>
        )}
      </div>
      <article ref={bodyRef} className="card-body x-post">
        {showVideo && <XVideo media={video} interactive={selected} />}
        {showShot && <img className="x-shot" src={shot.url} alt={`X post by @${post?.author.handle ?? "x"}`} draggable={false} referrerPolicy="no-referrer" onError={() => setShotFailed(true)} />}
        {mode === "reader" && post && !pending && <XReader post={post} />}
        {mode === "reader" && (pending || !post) && <p className="x-pending">{pendingLabel(card, post)}</p>}
      </article>
    </div>
  );
});
