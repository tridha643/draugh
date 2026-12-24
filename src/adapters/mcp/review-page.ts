import { Schema, Struct } from "effect";
import { DeskEvent } from "../../domain/api.ts";

export const Review = Schema.Struct({
  ...Struct.pick(DeskEvent.fields, ["instance", "cardId", "markId", "markIds", "marks", "message"]),
  authorKind: Schema.NullOr(Schema.String),
  markSource: Schema.optionalKey(Schema.String),
});
export type Review = typeof Review.Type;

export const ReviewPage = Schema.Struct({
  events: Schema.Array(Schema.Struct({ data: Review })),
  boardGeneration: Schema.optionalKey(Schema.String),
  cursor: Schema.String,
  hasMore: Schema.Boolean,
});
