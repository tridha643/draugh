import { Option, Schema } from "effect";
import { renderArticleMarkdown } from "../../domain/article.ts";
import { TweetId, isAllowedXUrl, type TweetRef } from "../../domain/tweet-ref.ts";
import type { XMediaItem, XPostSnapshot, XThreadPost } from "../../ports/hydrator.ts";

export const OptionalText = Schema.optional(Schema.NullOr(Schema.String));
export const Author = Schema.Struct({ screen_name: OptionalText, name: OptionalText });
const MediaItem = Schema.Struct({
  url: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  thumbnail_url: Schema.optional(Schema.NullOr(Schema.String)),
});
type MediaItem = typeof MediaItem.Type;

const FxTweet = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  type: Schema.optional(Schema.String),
  url: OptionalText,
  text: OptionalText,
  created_at: OptionalText,
  author: Schema.optional(Schema.NullOr(Author)),
  article: Schema.optional(Schema.Unknown),
  quote: Schema.optional(Schema.NullOr(Schema.Struct({ text: OptionalText }))),
  media: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        all: Schema.optional(Schema.Array(MediaItem)),
        photos: Schema.optional(Schema.Array(MediaItem)),
        videos: Schema.optional(Schema.Array(MediaItem)),
      }),
    ),
  ),
});
type FxTweet = typeof FxTweet.Type;

const FxEnvelope = Schema.Struct({
  code: Schema.optional(Schema.Number),
  status: Schema.optional(Schema.NullOr(FxTweet)),
  tweet: Schema.optional(Schema.NullOr(FxTweet)),
  thread: Schema.optional(Schema.NullOr(Schema.Array(FxTweet))),
});
type FxEnvelope = typeof FxEnvelope.Type;

export const decodeFx = Schema.decodeUnknownOption(FxEnvelope);

const decodeTweetId = Schema.decodeUnknownOption(TweetId);

export type Parsed = Omit<XPostSnapshot, "id" | "thread">;

export const trimmedText = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

export const safePostUrl = (raw: string | null | undefined, fallback: string): string => {
  const candidate = trimmedText(raw);
  return candidate !== null && isAllowedXUrl(candidate) ? candidate : fallback;
};

const mediaUrlsOf = (tweet: FxTweet): ReadonlyArray<string> => {
  const items = tweet.media?.all ?? [...(tweet.media?.photos ?? []), ...(tweet.media?.videos ?? [])];
  return items.flatMap((m) => (m.url === undefined ? [] : [m.url]));
};

const toMediaItem = (m: MediaItem): ReadonlyArray<XMediaItem> => {
  if (m.url === undefined) return [];
  if (m.type !== "video" && m.type !== "gif") return [{ type: "photo", url: m.url }];
  const poster = trimmedText(m.thumbnail_url);
  return [poster === null ? { type: "video", url: m.url } : { type: "video", url: m.url, poster }];
};

const mediaOf = (tweet: FxTweet): { readonly media?: ReadonlyArray<XMediaItem> } => {
  const media = (tweet.media?.all ?? []).flatMap(toMediaItem);
  return media.length === 0 ? {} : { media };
};

export const tweetOf = (envelope: FxEnvelope): FxTweet | null => {
  const tweet = envelope.status ?? envelope.tweet ?? null;
  return tweet?.type === "tombstone" ? null : tweet;
};

export const parseFxTweet = (tweet: FxTweet, ref: TweetRef): Parsed => {
  const article = renderArticleMarkdown(tweet.article);
  return {
    url: safePostUrl(tweet.url, ref.url),
    authorHandle: trimmedText(tweet.author?.screen_name) ?? ref.authorHandle,
    authorName: trimmedText(tweet.author?.name),
    createdAt: trimmedText(tweet.created_at),
    text: trimmedText(tweet.text),
    articleTitle: article.title,
    articleMarkdown: article.markdown,
    quoteText: trimmedText(tweet.quote?.text),
    mediaUrls: mediaUrlsOf(tweet),
    ...mediaOf(tweet),
    source: "fxtwitter",
  };
};

export const toThreadPost = (tweet: FxTweet): ReadonlyArray<XThreadPost> => {
  const id = Option.getOrNull(decodeTweetId(tweet.id === undefined ? "" : String(tweet.id)));
  return id === null
    ? []
    : [{ id, authorHandle: trimmedText(tweet.author?.screen_name), text: trimmedText(tweet.text) ?? "" }];
};
