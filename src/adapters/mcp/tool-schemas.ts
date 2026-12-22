import { Schema } from "effect";
import { BoardSnapshotQuery, PutCardRequest } from "../../domain/api.ts";
import { CardId, MarkId } from "../../domain/board-ids.ts";
import { BoardId } from "../../domain/workspace.ts";

export const NoArgs = Schema.Record(Schema.String, Schema.Never);

export const CardIdArg = CardId.annotate({
  description: "Card id (lowercase letters, digits, '-', '_').",
  examples: [Schema.decodeSync(CardId)("welcome")],
});

export const MarkIdArg = MarkId.annotate({
  description: "Mark id from list_marks or userFeedback[], without the leading '#'.",
  examples: [Schema.decodeSync(MarkId)("m12")],
});

export const IdempotencyKeyArg = PutCardRequest.fields.idempotencyKey.annotate({
  description: "Unique key per intended change (1-128 chars). Retrying with the same key and payload is a no-op.",
  examples: ["write-hero-2026-01-15T10:00"],
});

export const BoardIdArg = BoardId.annotate({
  description: "Target board ID from list_projects.",
  examples: [Schema.decodeSync(BoardId)("main")],
});
export const OptionalBoardId = Schema.optionalKey(
  BoardIdArg.annotate({
    description: "Omit for the session board. Set a board ID from list_projects for this call only.",
  }),
);

export const SinceArg = BoardSnapshotQuery.fields.since.annotate({
  description:
    "Filter cards and open marks to those newer than this board sequence. Other snapshot fields stay complete.",
});
