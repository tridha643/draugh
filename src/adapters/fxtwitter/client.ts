import { Effect, Layer, Option } from "effect";
import type { TweetRef } from "../../domain/tweet-ref.ts";
import { NotFoundError, UnavailableError } from "../../ports/errors.ts";
import { XHydrator, type XHydratorShape, type XThreadPost } from "../../ports/hydrator.ts";
import { type Parsed, decodeFx, tweetOf, parseFxTweet, toThreadPost } from "./fxtwitter-post.ts";
import { type HttpOutcome, fetchJson } from "./fetch-json.ts";
import { parseVx, syndicationToken, parseSyndication } from "./fallback-posts.ts";

const FX_STATUS_BASE = "https://api.fxtwitter.com/2/status";
const FX_THREAD_BASE = "https://api.fxtwitter.com/2/thread";
const VX_STATUS_BASE = "https://api.vxtwitter.com/Twitter/status";
const SYNDICATION_BASE = "https://cdn.syndication.twimg.com/tweet-result";

const RETRY_AFTER_SECONDS = 30;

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

interface XHydratorOptions {
  readonly fetchImpl?: typeof fetch;
}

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
