import { Schema } from "effect";
import type { AckMarkRequest, DeskEvent, ListMarksQuery, PutCardRequest } from "../domain/api.ts";
import type { AssetUpload } from "../domain/assets.ts";
import type { CardId, MarkId } from "../domain/board.ts";

/**
 * Only the fields the CLI prints; HTTP replies decode with `onExcessProperty: "preserve"`, so `--json` still
 * prints every field the server sent.
 */
export const CliMark = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  author: Schema.String,
  text: Schema.String,
  target: Schema.Struct({ cardId: Schema.NullOr(Schema.String) }),
});

export const CliMarkPage = Schema.Struct({ items: Schema.Array(CliMark), nextSeq: Schema.Number });

export const CliBoard = Schema.Struct({
  head: Schema.NullOr(Schema.String),
  seq: Schema.Number,
  palette: Schema.String,
  cards: Schema.Array(
    Schema.Struct({ id: Schema.String, kind: Schema.String, rev: Schema.Number, title: Schema.String }),
  ),
  openMarks: Schema.Array(CliMark),
});

export const CliCard = Schema.Struct({
  baseVersion: Schema.String,
  content: Schema.String,
  truncated: Schema.Boolean,
  totalBytes: Schema.Number,
});

/** A card write or mark reply: printed whole, identified by its `id`. */
export const CliRecord = Schema.Struct({ id: Schema.String });
export const CliAsset = Schema.Struct({ id: Schema.String, url: Schema.String });
export const CliAck = Schema.Struct({ mark: CliRecord });

/** What board CLI commands need from a board: in-process handlers, or a running Draugh over HTTP. */
export interface BoardClient {
  readonly snapshot: () => Promise<typeof CliBoard.Type>;
  readonly listMarks: (query: typeof ListMarksQuery.Type) => Promise<typeof CliMarkPage.Type>;
  readonly waitForFeedback: (waitSeconds: number) => Promise<typeof CliMarkPage.Type>;
  readonly getCard: (id: CardId, raw?: boolean) => Promise<typeof CliCard.Type | null>;
  readonly putCard: (id: CardId, req: typeof PutCardRequest.Type) => Promise<typeof CliRecord.Type>;
  readonly ackMark: (id: MarkId, req: typeof AckMarkRequest.Type) => Promise<typeof CliAck.Type | null>;
  readonly uploadAsset: (upload: AssetUpload) => Promise<typeof CliAsset.Type>;
  /** Backlog after `since`, then live events until `signal` aborts. */
  readonly events: (since: number, signal: AbortSignal) => AsyncIterable<DeskEvent>;
}
