import type { ReactElement } from "react";
import { isSafeHref, isSafeMediaUrl } from "../engine/safeLinks";
import type { XAuthor, XPost } from "../types";
import { XArticleMarkdown } from "./XArticleMarkdown";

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
