import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { isSafeHref } from "../engine/safeLinks";
import { isAutoHeight } from "../engine/sizing";
import type { Card, XMedia, XPost } from "../types";
import { IconButton } from "../components/icons";
import { XReader } from "./XReader";
import { useXPost } from "./useXPost";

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
