import { Schema } from "effect";
import { CardId } from "../../domain/board-ids.ts";
import { BoardId } from "../../domain/workspace.ts";

const EventArgs = Schema.Struct({ boardId: Schema.optionalKey(BoardId), cardId: Schema.optionalKey(CardId) });
export type EventArgs = typeof EventArgs.Type;

const NonNegativeInt = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
);

export const PollParams = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optionalKey(EventArgs),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  maxAgeMs: Schema.optionalKey(NonNegativeInt),
  maxEvents: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 50 })))),
});

const WHSEC_RE = /^whsec_[A-Za-z0-9+/]+={0,2}$/;

const isWebhookSecret = (raw: string): boolean => {
  if (!WHSEC_RE.test(raw)) return false;
  const bytes = Buffer.from(raw.slice("whsec_".length), "base64").length;
  return bytes >= 24 && bytes <= 64;
};

const WebhookSecret = Schema.String.pipe(
  Schema.check(Schema.makeFilter((raw: string) => isWebhookSecret(raw) || "must be whsec_ + base64 of 24-64 bytes")),
);

export const SubscribeParams = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optionalKey(EventArgs),
  delivery: Schema.Struct({
    mode: Schema.optionalKey(Schema.Literals(["webhook"])),
    url: Schema.String,
    secret: WebhookSecret,
  }),
  ttlMs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

export const UnsubscribeParams = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optionalKey(EventArgs),
  delivery: Schema.Struct({ url: Schema.String }),
});
