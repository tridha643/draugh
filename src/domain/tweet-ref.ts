import { Option, Schema } from "effect";

const TWEET_ID_RE = /^\d{1,25}$/;

export const TweetId = Schema.String.pipe(Schema.check(Schema.isPattern(TWEET_ID_RE)), Schema.brand("TweetId"));
export type TweetId = typeof TweetId.Type;

const parseTweetId = (raw: string): TweetId | null => Option.getOrNull(Schema.decodeUnknownOption(TweetId)(raw));

const ALLOWED_X_HOSTS: ReadonlySet<string> = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "mobile.x.com",
  "fxtwitter.com",
  "api.fxtwitter.com",
  "publish.twitter.com",
]);

const parseAllowedXUrl = (raw: string): URL | null => {
  const url = URL.parse(raw);
  if (url === null || url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
  return ALLOWED_X_HOSTS.has(url.hostname.toLowerCase()) ? url : null;
};

export const isAllowedXUrl = (raw: string): boolean => parseAllowedXUrl(raw) !== null;

const TWEET_STATUS_PATH_RE = /^\/([A-Za-z0-9_]{1,64})\/status\/(\d+)(?:\/.*)?$/i;

export interface TweetRef {
  readonly id: TweetId;
  readonly url: string;
  readonly authorHandle: string | null;
}

export const parseTweetRef = (input: string): TweetRef | null => {
  const trimmed = input.trim();
  const bare = parseTweetId(trimmed);
  if (bare !== null) return { id: bare, url: `https://x.com/i/status/${bare}`, authorHandle: null };
  const url = parseAllowedXUrl(trimmed);
  if (url === null) return null;
  const match = TWEET_STATUS_PATH_RE.exec(url.pathname);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const id = parseTweetId(match[2]);
  return id === null ? null : { id, url: `https://x.com/${match[1]}/status/${id}`, authorHandle: match[1] };
};
