import { createHash } from "node:crypto";
import { Option, Schema } from "effect";

export const CARD_KINDS = ["html", "md", "diff", "shader", "x-post", "image"] as const;
export const CardKind = Schema.Literals(CARD_KINDS);
export type CardKind = typeof CardKind.Type;

export const PALETTES = ["light", "peach", "black", "night"] as const;
export const Palette = Schema.Literals(PALETTES);
export type Palette = typeof Palette.Type;

export const SCOPES = ["read", "write", "ingest", "webhooks"] as const;
export const Scope = Schema.Literals(SCOPES);
export type Scope = typeof Scope.Type;

/** Only humans move a mark from `open` to `resolved`. */
export const MARK_STATUSES = ["open", "resolved"] as const;
const MarkStatus = Schema.Literals(MARK_STATUSES);
export type MarkStatus = typeof MarkStatus.Type;

/** Sticky-note paper tone; absent means `default`. */
export const MARK_TONES = ["default", "butter", "rose", "mist", "sage"] as const;
export const MarkTone = Schema.Literals(MARK_TONES);
export type MarkTone = typeof MarkTone.Type;

/** Agent `seen_by` acknowledgements; agents never resolve. */
export const ACK_STATUSES = ["seen", "working", "addressed"] as const;
export const AckStatus = Schema.Literals(ACK_STATUSES);
export type AckStatus = typeof AckStatus.Type;

const CARD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MARK_ID_RE = /^m[1-9]\d{0,11}$/;
const INSTANCE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}@[a-z0-9][a-z0-9._-]{0,63}$/;
const TWEET_ID_RE = /^\d{1,25}$/;
const BASE_VERSION_RE = /^sha256:[0-9a-f]{64}$/;

/** Card file stem: `.board/cards/<id>.<ext>`. */
export const CardId = Schema.String.pipe(Schema.check(Schema.isPattern(CARD_ID_RE)), Schema.brand("CardId"));
export type CardId = typeof CardId.Type;

/** Human mark handle, rendered as `#m1` in margin notes. */
export const MarkId = Schema.String.pipe(Schema.check(Schema.isPattern(MARK_ID_RE)), Schema.brand("MarkId"));
export type MarkId = typeof MarkId.Type;

/** Caller identity `name@label`, e.g. `tri@mac` or `codex@vps-1`. */
export const InstanceId = Schema.String.pipe(
  Schema.check(Schema.isPattern(INSTANCE_ID_RE)),
  Schema.brand("InstanceId"),
);
export type InstanceId = typeof InstanceId.Type;

export const TweetId = Schema.String.pipe(Schema.check(Schema.isPattern(TWEET_ID_RE)), Schema.brand("TweetId"));
export type TweetId = typeof TweetId.Type;

/** Content hash used as the card `If-Match` precondition: `sha256:<hex>`. */
export const BaseVersion = Schema.String.pipe(
  Schema.check(Schema.isPattern(BASE_VERSION_RE)),
  Schema.brand("BaseVersion"),
);
export type BaseVersion = typeof BaseVersion.Type;

/** Monotonic board event counter. */
export const Seq = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

const Extent = Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0)));

export const Frame = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, w: Extent, h: Extent, zIndex: Schema.Int });
export type Frame = typeof Frame.Type;

/** Lineage connector drawn under cards from `from` to `to`. */
export const Edge = Schema.Struct({ from: CardId, to: CardId });
export type Edge = typeof Edge.Type;

export const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
export type Point = typeof Point.Type;

const StrokePoint = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  pressure: Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
});

/** `perfect-freehand` crimson brush stroke in world coordinates. */
export const InkStroke = Schema.Struct({ id: Schema.String, points: Schema.Array(StrokePoint), size: Extent });

/** `roughjs` sketch shape; the stored `seed` keeps re-renders identical. */
export const RoughShape = Schema.Struct({
  id: Schema.String,
  shape: Schema.Literals(["rect", "ellipse", "line", "arrow"]),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  seed: Schema.Int,
  hachure: Schema.Boolean,
});

/** World-space bounding box of a mark, optionally attached to one card. */
export const MarkTarget = Schema.Struct({
  cardId: Schema.NullOr(CardId),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
});
export type MarkTarget = typeof MarkTarget.Type;

const MarkReply = Schema.Struct({
  instance: InstanceId,
  status: AckStatus,
  body: Schema.NullOr(Schema.String),
  commitSha: Schema.NullOr(Schema.String),
  at: Schema.String,
});

export const MarkRecord = Schema.Struct({
  id: MarkId,
  seq: Seq,
  author: InstanceId,
  status: MarkStatus,
  text: Schema.String,
  tone: Schema.optionalKey(MarkTone),
  target: MarkTarget,
  anchor: Point,
  strokes: Schema.Array(InkStroke),
  shapes: Schema.Array(RoughShape),
  replies: Schema.Array(MarkReply),
  createdAt: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
});
export type MarkRecord = typeof MarkRecord.Type;

export const CardRecord = Schema.Struct({
  id: CardId,
  kind: CardKind,
  title: Schema.String,
  content: Schema.String,
  frame: Frame,
  baseVersion: BaseVersion,
  rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1))),
  seq: Seq,
  author: InstanceId,
  updatedAt: Schema.String,
});
export type CardRecord = typeof CardRecord.Type;

export const BoardState = Schema.Struct({
  head: Schema.NullOr(Schema.String),
  seq: Seq,
  palette: Palette,
  cards: Schema.Array(CardRecord),
  marks: Schema.Array(MarkRecord),
  edges: Schema.Array(Edge),
});
export type BoardState = typeof BoardState.Type;

export const parseCardId = (raw: string): CardId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(CardId)(raw.trim()));

export const parseMarkId = (raw: string): MarkId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(MarkId)(raw.trim().replace(/^#/, "")));

export const parseInstanceId = (raw: string): InstanceId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(InstanceId)(raw.trim().toLowerCase()));

const parseTweetId = (raw: string): TweetId | null => Option.getOrNull(Schema.decodeUnknownOption(TweetId)(raw));

export const baseVersionOf = (content: string): BaseVersion =>
  Schema.decodeSync(BaseVersion)(`sha256:${createHash("sha256").update(content).digest("hex")}`);

const TWEET_URL_RE = /(?:x\.com|twitter\.com)\/([^/]+)\/status\/(\d+)/i;

export interface TweetRef {
  readonly id: TweetId;
  readonly url: string;
  readonly authorHandle: string | null;
}

/** Accepts an `x.com` / `twitter.com` status URL or a bare numeric snowflake. */
export const parseTweetRef = (input: string): TweetRef | null => {
  const trimmed = input.trim();
  const match = TWEET_URL_RE.exec(trimmed);
  if (match?.[1] !== undefined && match[2] !== undefined) {
    const id = parseTweetId(match[2]);
    if (id !== null) return { id, url: `https://x.com/${match[1]}/status/${id}`, authorHandle: match[1] };
  }
  const id = parseTweetId(trimmed);
  return id === null ? null : { id, url: `https://x.com/i/status/${id}`, authorHandle: null };
};

const CARD_EXTENSIONS = {
  html: "html",
  md: "md",
  diff: "diff",
  shader: "glsl",
  "x-post": "x.json",
  image: "image.json",
} satisfies Record<CardKind, string>;

/** File extension for `.board/cards/<id>.<ext>`; image cards store asset metadata, not bytes. */
export const cardExtensionForKind = (kind: CardKind): string => CARD_EXTENSIONS[kind];
