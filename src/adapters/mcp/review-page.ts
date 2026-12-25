import { Schema, Struct } from "effect";
import { SavedEvent } from "../../domain/saved-events.ts";

export const Review = Schema.Struct({
  ...Struct.pick(SavedEvent.fields, ["instance", "cardId", "markId", "markIds", "marks", "message"]),
  authorKind: Schema.NullOr(Schema.String),
  markSource: Schema.optionalKey(Schema.String),
});
export type Review = typeof Review.Type;

export const pageOfReviews = <S extends Schema.Top>(data: S) =>
  Schema.Struct({
    events: Schema.Array(Schema.Struct({ data })),
    boardGeneration: Schema.optionalKey(Schema.String),
    cursor: Schema.String,
    hasMore: Schema.Boolean,
  });
