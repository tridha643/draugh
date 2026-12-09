import { Effect, Layer, Option, Schema } from "effect";
import { renderArticleMarkdown } from "../../domain/article.ts";
import { TweetId, isAllowedXUrl, type TweetRef } from "../../domain/board.ts";
import { MAX_X_RESPONSE_BYTES } from "../../domain/limits.ts";
import { NotFoundError, UnavailableError } from "../../ports/errors.ts";
import {
  XHydrator,
  type XHydratorShape,
  type XMediaItem,
  type XPostSnapshot,
  type XThreadPost,
} from "../../ports/hydrator.ts";

const USER_AGENT = "desk-x-hydrator/1.0 (+local-personal-workspace)";
const FX_STATUS_BASE = "https://api.fxtwitter.com/2/status";
const FX_THREAD_BASE = "https://api.fxtwitter.com/2/thread";
const VX_STATUS_BASE = "https://api.vxtwitter.com/Twitter/status";
const SYNDICATION_BASE = "https://cdn.syndication.twimg.com/tweet-result";
const X_FETCH_TIMEOUT_MS = 10_000;
const RETRY_AFTER_SECONDS = 30;

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));
const Author = Schema.Struct({ screen_name: OptionalText, name: OptionalText });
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

const decodeFx = Schema.decodeUnknownOption(FxEnvelope);
const decodeVx = Schema.decodeUnknownOption(VxPayload);
const decodeSyndication = Schema.decodeUnknownOption(SyndicationPayload);
const decodeTweetId = Schema.decodeUnknownOption(TweetId);

/** Snapshot fields a provider parsed; `id` and the canonical `url` come from the request. */
type Parsed = Omit<XPostSnapshot, "id" | "thread">;

interface HttpOutcome {
  readonly status: number;
  readonly payload: unknown;
}

const NETWORK_FAILURE: HttpOutcome = { status: 0, payload: null };

const text = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

const safePostUrl = (raw: string | null | undefined, fallback: string): string => {
  const candidate = text(raw);
  return candidate !== null && isAllowedXUrl(candidate) ? candidate : fallback;
};

const declaredLengthExceeds = (res: Response, maxBytes: number): boolean =>
  Number(res.headers.get("content-length")) > maxBytes;

const parseOutcome = (status: number, chunks: ReadonlyArray<Uint8Array>, total: number): HttpOutcome => {
  try {
    return { status, payload: JSON.parse(Buffer.concat(chunks, total).toString("utf8")) };
  } catch {
    return { status, payload: null };
  }
};

/** Reads up to `maxBytes` from `res.body`, cancelling the stream and yielding `null` payload past the cap. */
const readBoundedOutcome = async (res: Response, maxBytes: number): Promise<HttpOutcome> => {
  if (declaredLengthExceeds(res, maxBytes)) {
    await res.body?.cancel();
    return { status: res.status, payload: null };
  }
  const reader = res.body?.getReader();
  if (reader === undefined) return { status: res.status, payload: null };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return parseOutcome(res.status, chunks, total);
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { status: res.status, payload: null };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
};

const fetchJson = async (doFetch: typeof fetch, url: string): Promise<HttpOutcome> => {
  try {
    const res = await doFetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(X_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { status: res.status, payload: null };
    }
    return await readBoundedOutcome(res, MAX_X_RESPONSE_BYTES);
  } catch {
    return NETWORK_FAILURE;
  }
};

/** Same token X's own embed uses for `cdn.syndication.twimg.com`. */
export const syndicationToken = (id: string): string =>
  ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");

const mediaUrlsOf = (tweet: FxTweet): ReadonlyArray<string> => {
  const items = tweet.media?.all ?? [...(tweet.media?.photos ?? []), ...(tweet.media?.videos ?? [])];
  return items.flatMap((m) => (m.url === undefined ? [] : [m.url]));
};

const toMediaItem = (m: MediaItem): ReadonlyArray<XMediaItem> => {
  if (m.url === undefined) return [];
  if (m.type !== "video" && m.type !== "gif") return [{ type: "photo", url: m.url }];
  const poster = text(m.thumbnail_url);
  return [poster === null ? { type: "video", url: m.url } : { type: "video", url: m.url, poster }];
};

/** Typed media from `media.all`; omitted when FxTwitter returned none, so other providers' snapshots stay unchanged. */
const mediaOf = (tweet: FxTweet): { readonly media?: ReadonlyArray<XMediaItem> } => {
  const media = (tweet.media?.all ?? []).flatMap(toMediaItem);
  return media.length === 0 ? {} : { media };
};

const tweetOf = (envelope: FxEnvelope): FxTweet | null => {
  const tweet = envelope.status ?? envelope.tweet ?? null;
  return tweet?.type === "tombstone" ? null : tweet;
};

const parseFxTweet = (tweet: FxTweet, ref: TweetRef): Parsed => {
  const article = renderArticleMarkdown(tweet.article);
  return {
    url: safePostUrl(tweet.url, ref.url),
    authorHandle: text(tweet.author?.screen_name) ?? ref.authorHandle,
    authorName: text(tweet.author?.name),
    createdAt: text(tweet.created_at),
    text: text(tweet.text),
    articleTitle: article.title,
    articleMarkdown: article.markdown,
    quoteText: text(tweet.quote?.text),
    mediaUrls: mediaUrlsOf(tweet),
    ...mediaOf(tweet),
    source: "fxtwitter",
  };
};

const toThreadPost = (tweet: FxTweet): ReadonlyArray<XThreadPost> => {
  const id = Option.getOrNull(decodeTweetId(tweet.id === undefined ? "" : String(tweet.id)));
  return id === null ? [] : [{ id, authorHandle: text(tweet.author?.screen_name), text: text(tweet.text) ?? "" }];
};

const parseVx = (payload: unknown, ref: TweetRef): Parsed | null =>
  Option.match(decodeVx(payload), {
    onNone: () => null,
    onSome: (d) => ({
      url: safePostUrl(d.tweetURL, ref.url),
      authorHandle: text(d.user_screen_name) ?? ref.authorHandle,
      authorName: text(d.user_name),
      createdAt: text(d.date),
      text: text(d.text),
      articleTitle: text(d.article?.title),
      articleMarkdown: text(d.article?.preview_text),
      quoteText: text(d.qrt?.text),
      mediaUrls: d.mediaURLs ?? [],
      source: "vxtwitter",
    }),
  });

const parseSyndication = (payload: unknown, ref: TweetRef): Parsed | null =>
  Option.match(decodeSyndication(payload), {
    onNone: () => null,
    onSome: (d) => ({
      url: ref.url,
      authorHandle: text(d.user?.screen_name) ?? ref.authorHandle,
      authorName: text(d.user?.name),
      createdAt: text(d.created_at),
      text: text(d.text),
      articleTitle: null,
      articleMarkdown: null,
      quoteText: text(d.quoted_tweet?.text),
      mediaUrls: (d.mediaDetails ?? []).flatMap((m) => text(m.media_url_https) ?? []),
      source: "syndication",
    }),
  });

const NOT_FOUND_CODES: ReadonlySet<number> = new Set([400, 401, 404]);

type FxResult =
  | { readonly kind: "ok"; readonly parsed: Parsed }
  | { readonly kind: "not-found" }
  | { readonly kind: "fallback" };

const classifyFx = (outcome: HttpOutcome, ref: TweetRef): FxResult => {
  if (NOT_FOUND_CODES.has(outcome.status)) return { kind: "not-found" };
  const envelope = Option.getOrNull(decodeFx(outcome.payload));
  if (envelope === null) return { kind: "fallback" };
  if (NOT_FOUND_CODES.has(envelope.code ?? outcome.status)) return { kind: "not-found" };
  const tweet = tweetOf(envelope);
  return tweet === null ? { kind: "not-found" } : { kind: "ok", parsed: parseFxTweet(tweet, ref) };
};

export interface XHydratorOptions {
  /** Injected in tests so hydration never touches the network. */
  readonly fetchImpl?: typeof fetch;
}

/** FxTwitter v2 first; vxtwitter, then X syndication, when FxTwitter is down or unparseable. */
export const makeXHydrator = (options: XHydratorOptions = {}): XHydratorShape => {
  const doFetch = options.fetchImpl ?? fetch;
  const get = (url: string): Effect.Effect<HttpOutcome> => Effect.promise(() => fetchJson(doFetch, url));

  const fallbacks = (ref: TweetRef): Effect.Effect<Parsed, UnavailableError> =>
    get(`${VX_STATUS_BASE}/${ref.id}`).pipe(
      Effect.map((vx) => parseVx(vx.payload, ref)),
      Effect.flatMap((vx) =>
        vx === null
          ? get(`${SYNDICATION_BASE}?id=${ref.id}&token=${syndicationToken(ref.id)}`).pipe(
              Effect.map((syn) => parseSyndication(syn.payload, ref)),
            )
          : Effect.succeed(vx),
      ),
      Effect.flatMap((parsed) =>
        parsed === null
          ? Effect.fail(
              new UnavailableError({
                message: `X post ${ref.id} could not be hydrated from any provider`,
                retryAfterSeconds: RETRY_AFTER_SECONDS,
              }),
            )
          : Effect.succeed(parsed),
      ),
    );

  const threadOf = (ref: TweetRef): Effect.Effect<ReadonlyArray<XThreadPost>> =>
    get(`${FX_THREAD_BASE}/${ref.id}`).pipe(
      Effect.map((out) => {
        const envelope = Option.getOrNull(decodeFx(out.payload));
        return (envelope?.thread ?? []).flatMap(toThreadPost);
      }),
    );

  const primary = (ref: TweetRef): Effect.Effect<Parsed, NotFoundError | UnavailableError> =>
    get(`${FX_STATUS_BASE}/${ref.id}`).pipe(
      Effect.flatMap((outcome): Effect.Effect<Parsed, NotFoundError | UnavailableError> => {
        const result = classifyFx(outcome, ref);
        if (result.kind === "ok") return Effect.succeed(result.parsed);
        if (result.kind === "not-found") {
          return Effect.fail(new NotFoundError({ message: `X post ${ref.id} not found or unavailable` }));
        }
        return fallbacks(ref);
      }),
    );

  return {
    hydrate: (ref, opts) =>
      Effect.gen(function* () {
        const parsed = yield* primary(ref);
        const thread = opts.includeThread && parsed.source === "fxtwitter" ? yield* threadOf(ref) : [];
        return { id: ref.id, ...parsed, thread };
      }),
  };
};

export const XHydratorLayer = (options: XHydratorOptions = {}): Layer.Layer<XHydrator> =>
  Layer.succeed(XHydrator, makeXHydrator(options));
