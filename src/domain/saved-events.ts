import { Schema } from "effect";
import { DeskEvent, EventMark } from "./api.ts";
import type { CardId } from "./board-ids.ts";
import type { BoardId } from "./workspace.ts";

// why: Cloudflare Boards and Cards saved before their ids were checked can have capitals and dots, and still need their reviews.
export const SavedBoardId = Schema.String.pipe(Schema.brand("BoardId"));
export const parseSavedBoardId = (raw: string): BoardId | null =>
  /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(raw) ? Schema.decodeSync(SavedBoardId)(raw) : null;

const SavedCardId = Schema.NullOr(Schema.String.pipe(Schema.brand("CardId"))) satisfies Schema.Schema<CardId | null>;

export const SavedEvent = Schema.Struct({
  ...DeskEvent.fields,
  cardId: SavedCardId,
  boardId: Schema.optionalKey(SavedBoardId),
  marks: Schema.optionalKey(Schema.Array(Schema.Struct({ ...EventMark.fields, cardId: SavedCardId }))),
});
