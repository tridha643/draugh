/** Decodes an X post card's content from untrusted wire JSON. */
import type { XMedia, XPost, XSnapshot } from "../../types";
import { isSafeMediaUrl } from "../bridge";
import { isObj, type Loose } from "../loose";
import { optionalString, readNumber, readString, toArray } from "./wireFields";

function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && isSafeMediaUrl(value);
}

function isHttpsUrl(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\//.test(value);
}

/** First lines of an X Article as plain text: Markdown markers and link targets dropped. */
function articleExcerpt(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+|^[-*>]\s+|^\d+[.)]\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

/** `snapshotUrl` must be a same-origin `/a/` asset so a hostile card cannot point the board at another origin. */
function toXSnapshot(value: Loose): XSnapshot | undefined {
  const url = optionalString(value.snapshotUrl);
  const width = readNumber(value.snapshotWidth, 0);
  const height = readNumber(value.snapshotHeight, 0);
  if (!url || !/^\/a\/[\w.-]+$/.test(url) || width <= 0 || height <= 0) return undefined;
  return { url, width, height };
}

/** Typed media: only https URLs, so a hostile card can never point a `<video>` at a script or data URL. */
function toXMedia(value: unknown): XMedia[] {
  if (!isObj(value) || !isHttpsUrl(value.url)) return [];
  if (value.type === "video") {
    const posterField = isHttpsUrl(value.poster) ? { poster: value.poster } : {};
    return [{ type: "video", url: value.url, ...posterField }];
  }
  return value.type === "photo" ? [{ type: "photo", url: value.url }] : [];
}

/** A post that only carries its X Article reads better without the bare `x.com/i/article/<id>` link. */
function withoutArticleLink(text: string): string {
  return text.replace(/\s*https?:\/\/(?:x|twitter)\.com\/i\/article\/\d+\s*/g, " ").trim();
}

function toXAuthor(value: Loose): XPost["author"] {
  const author = isObj(value.author) ? value.author : {};
  const handle = readString(author.handle ?? author.screen_name ?? value.authorHandle, "");
  const name = readString(author.name ?? value.authorName, handle);
  const avatar = optionalString(author.avatarUrl ?? author.avatar_url);
  return { name, handle, avatarUrl: avatar !== undefined && isSafeMediaUrl(avatar) ? avatar : undefined };
}

/** The quoted post, sent nested as `quote` or flat as `quoteText`; undefined without text. */
function toXQuote(value: Loose): XPost["quote"] {
  const quote = isObj(value.quote) ? value.quote : null;
  const text = quote ? readString(quote.text, "") : optionalString(value.quoteText);
  if (!text) return undefined;
  const author = quote && isObj(quote.author) ? quote.author : {};
  return {
    author: {
      name: readString(author.name, "Quoted post"),
      handle: readString(author.handle ?? author.screen_name, "x"),
    },
    text,
  };
}

/** The X Article, sent nested as `article` or flat as `articleTitle` / `articleMarkdown`; undefined without a title. */
function toXArticle(value: Loose): XPost["article"] {
  const article = isObj(value.article) ? value.article : null;
  const title = article ? readString(article.title, "") : optionalString(value.articleTitle);
  if (!title) return undefined;
  const markdown = optionalString(article ? article.markdown : value.articleMarkdown);
  const excerpt = article ? readString(article.excerpt ?? article.preview_text, "") : articleExcerpt(markdown ?? "");
  return markdown ? { title, excerpt, markdown } : { title, excerpt };
}

export function toXPost(value: unknown): XPost | undefined {
  if (!isObj(value)) return undefined;
  const article = toXArticle(value);
  const snapshot = toXSnapshot(value);
  const media = toArray(value.media).flatMap(toXMedia);
  const text = readString(value.text, "");
  return {
    url: readString(value.url, ""),
    author: toXAuthor(value),
    text: article ? withoutArticleLink(text) : text,
    createdAt: optionalString(value.createdAt ?? value.created_at),
    quote: toXQuote(value),
    article,
    mediaUrls: toArray(value.mediaUrls).filter(isHttpUrl),
    ...(media.length > 0 ? { media } : {}),
    ...(snapshot ? { snapshot } : {}),
  };
}
