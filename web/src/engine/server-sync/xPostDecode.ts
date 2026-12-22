import type { XMedia, XPost, XSnapshot } from "../../types";
import { isSafeMediaUrl } from "../safeLinks";
import { isObj, type Loose } from "../loose";
import { optionalString, readNumber, readString, toArray } from "./wireFields";

function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && isSafeMediaUrl(value);
}

function isHttpsUrl(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\//.test(value);
}

function articleExcerpt(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+|^[-*>]\s+|^\d+[.)]\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function toXSnapshot(value: Loose): XSnapshot | undefined {
  const url = optionalString(value.snapshotUrl);
  const width = readNumber(value.snapshotWidth, 0);
  const height = readNumber(value.snapshotHeight, 0);
  if (!url || !/^\/a\/[\w.-]+$/.test(url) || width <= 0 || height <= 0) return undefined;
  return { url, width, height };
}

function toXMedia(value: unknown): XMedia[] {
  if (!isObj(value) || !isHttpsUrl(value.url)) return [];
  if (value.type === "video") {
    const posterField = isHttpsUrl(value.poster) ? { poster: value.poster } : {};
    return [{ type: "video", url: value.url, ...posterField }];
  }
  return value.type === "photo" ? [{ type: "photo", url: value.url }] : [];
}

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
