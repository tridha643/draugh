import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { cardRawUrl } from "../engine/server-sync/cardUrls";
import { parseXPostContent } from "../engine/server-sync/cardContent";
import { isSafeHref, isSafeMediaUrl } from "../engine/safeLinks";
import { parseMarkdown, type Block, type Inline } from "../engine/markdown";
import { isAutoHeight } from "../engine/sizing";
import type { Card, XAuthor, XMedia, XPost } from "../types";
import { IconButton } from "../components/icons";

export function useXPost(card: Card): XPost | null | undefined {
  const url = cardRawUrl(card);
  const key = `${url}:${card.rev}`;
  const [loaded, setLoaded] = useState<{ key: string; post: XPost | null }>();
  useEffect(() => {
    if (card.x) return;
    const controller = new AbortController();
    const load = async () => {
      const res = await fetch(url, { signal: controller.signal });
      const detail = res.ok ? await res.json() : null;
      return detail?.content ? parseXPostContent(detail.content) : null;
    };
    void load().catch(() => null).then((post) => {
      if (!controller.signal.aborted) setLoaded({ key, post: post ?? null });
    });
    return () => controller.abort();
  }, [key, url, card.x]);
  return card.x ?? (loaded?.key === key ? loaded.post : undefined);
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

export function readerImages(post: XPost): string[] {
  if (post.media) return post.media.flatMap((m) => (m.type === "photo" ? [m.url] : m.poster ? [m.poster] : []));
  return post.mediaUrls.filter((u) => !/\.(?:mp4|m3u8)(?:\?|$)/i.test(u));
}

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
  readonly onContentHeight?: (id: string, h: number) => void;
  readonly dimmed?: "branch" | "search";
}

type XMode = "video" | "shot" | "reader";

const MODE_BUTTONS: ReadonlyArray<{ readonly mode: XMode; readonly icon: "play" | "image" | "reader"; readonly label: string }> = [
  { mode: "video", icon: "play", label: "Video player" },
  { mode: "shot", icon: "image", label: "2× X snapshot" },
  { mode: "reader", icon: "reader", label: "Reader text" },
];

export function availableXModes(post: XPost | undefined, shotOk: boolean): XMode[] {
  if (!post || post.pending) return ["reader"];
  const modes: XMode[] = [];
  if (post.media?.some((m) => m.type === "video")) modes.push("video");
  if (post.snapshot && shotOk) modes.push("shot");
  modes.push("reader");
  return modes;
}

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

function useReaderHeight(card: Card, active: boolean, onContentHeight: XPostCardProps["onContentHeight"]) {
  const bodyRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    const reader = body?.querySelector<HTMLElement>(".x-reader");
    if (!active || !body || !reader || !onContentHeight) return;
    const measure = (): void => {
      const style = getComputedStyle(body);
      const unzoomedHeight = reader.offsetHeight;
      onContentHeight(card.id, unzoomedHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(reader);
    measure();
    return () => observer.disconnect();
  }, [active, card.id, card.frame.w, card.frame.h, onContentHeight]);
  return bodyRef;
}

export const XPostCard = memo(function XPostCard({ card, rank, selected, onExpand, onContentHeight, dimmed }: XPostCardProps): ReactElement {
  const loaded = useXPost(card);
  const post = loaded ?? undefined;
  const [picked, setPicked] = useState<XMode | null>(null);
  const [failedShot, setFailedShot] = useState<string>();
  const { x, y, w, h } = card.frame;
  const href = post && !post.pending && isSafeHref(post.url) ? post.url : null;
  const modes = availableXModes(post, failedShot !== post?.snapshot?.url);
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
        {showShot && <img className="x-shot" src={shot.url} alt={`X post by @${post?.author.handle ?? "x"}`} draggable={false} referrerPolicy="no-referrer" onError={() => setFailedShot(shot.url)} />}
        {mode === "reader" && post && !pending && <XReader post={post} />}
        {mode === "reader" && (pending || !post) && <p className="x-pending">{loaded === null ? "Couldn’t load this post." : pendingLabel(card, post)}</p>}
      </article>
    </div>
  );
});
