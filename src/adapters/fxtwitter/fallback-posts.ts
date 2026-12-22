import { Option, Schema } from "effect";
import type { TweetRef } from "../../domain/tweet-ref.ts";
import { OptionalText, Author, type Parsed, safePostUrl, trimmedText } from "./fxtwitter-post.ts";

const VxPayload = Schema.Struct({
  tweetID: Schema.String,
  tweetURL: OptionalText,
  user_screen_name: OptionalText,
  user_name: OptionalText,
  date: OptionalText,
  text: OptionalText,
  mediaURLs: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  article: Schema.optional(Schema.NullOr(Schema.Struct({ title: OptionalText, preview_text: OptionalText }))),
  qrt: Schema.optional(Schema.NullOr(Schema.Struct({ text: OptionalText }))),
});

const SyndicationPayload = Schema.Struct({
  id_str: Schema.String,
  created_at: OptionalText,
  text: OptionalText,
  user: Schema.optional(Schema.NullOr(Author)),
  quoted_tweet: Schema.optional(Schema.NullOr(Schema.Struct({ text: OptionalText }))),
  mediaDetails: Schema.optional(Schema.Array(Schema.Struct({ media_url_https: OptionalText }))),
});

const decodeVx = Schema.decodeUnknownOption(VxPayload);
const decodeSyndication = Schema.decodeUnknownOption(SyndicationPayload);

// why: X's own embed computes this token for `cdn.syndication.twimg.com`.
export const syndicationToken = (id: string): string =>
  ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");

export const parseVx = (payload: unknown, ref: TweetRef): Parsed | null =>
  Option.match(decodeVx(payload), {
    onNone: () => null,
    onSome: (d) => ({
      url: safePostUrl(d.tweetURL, ref.url),
      authorHandle: trimmedText(d.user_screen_name) ?? ref.authorHandle,
      authorName: trimmedText(d.user_name),
      createdAt: trimmedText(d.date),
      text: trimmedText(d.text),
      articleTitle: trimmedText(d.article?.title),
      articleMarkdown: trimmedText(d.article?.preview_text),
      quoteText: trimmedText(d.qrt?.text),
      mediaUrls: d.mediaURLs ?? [],
      source: "vxtwitter",
    }),
  });

export const parseSyndication = (payload: unknown, ref: TweetRef): Parsed | null =>
  Option.match(decodeSyndication(payload), {
    onNone: () => null,
    onSome: (d) => ({
      url: ref.url,
      authorHandle: trimmedText(d.user?.screen_name) ?? ref.authorHandle,
      authorName: trimmedText(d.user?.name),
      createdAt: trimmedText(d.created_at),
      text: trimmedText(d.text),
      articleTitle: null,
      articleMarkdown: null,
      quoteText: trimmedText(d.quoted_tweet?.text),
      mediaUrls: (d.mediaDetails ?? []).flatMap((m) => trimmedText(m.media_url_https) ?? []),
      source: "syndication",
    }),
  });
