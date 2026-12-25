import { createHash } from "node:crypto";
import { Option, Schema } from "effect";

const CARD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const MARK_ID_RE = /^m[1-9]\d{0,11}$/u;
const INSTANCE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}@[a-z0-9][a-z0-9._-]{0,63}$/u;

const BASE_VERSION_RE = /^sha256:[0-9a-f]{64}$/u;

export const CardId = Schema.String.pipe(Schema.check(Schema.isPattern(CARD_ID_RE)), Schema.brand("CardId"));
export type CardId = typeof CardId.Type;

export const MarkId = Schema.String.pipe(Schema.check(Schema.isPattern(MARK_ID_RE)), Schema.brand("MarkId"));
export type MarkId = typeof MarkId.Type;

export const InstanceId = Schema.String.pipe(
  Schema.check(Schema.isPattern(INSTANCE_ID_RE)),
  Schema.brand("InstanceId"),
);
export type InstanceId = typeof InstanceId.Type;

export const BaseVersion = Schema.String.pipe(
  Schema.check(Schema.isPattern(BASE_VERSION_RE)),
  Schema.brand("BaseVersion"),
);
export type BaseVersion = typeof BaseVersion.Type;

export const Seq = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export const parseCardId = (raw: string): CardId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(CardId)(raw.trim()));

export const parseMarkId = (raw: string): MarkId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(MarkId)(raw.trim().replace(/^#/, "")));

export const parseInstanceId = (raw: string): InstanceId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(InstanceId)(raw.trim().toLowerCase()));

export const baseVersionOf = (content: string): BaseVersion =>
  Schema.decodeSync(BaseVersion)(`sha256:${createHash("sha256").update(content).digest("hex")}`);
