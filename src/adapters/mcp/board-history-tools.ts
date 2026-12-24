import { Schema } from "effect";
import { BoardHistoryQuery, RestoreBoardRequest } from "../../domain/api.ts";
import { FeedQuery } from "../../domain/workspace.ts";
import { jsonResult } from "./tool-output.ts";
import { defineBoardTool, READ_ONLY, defineTool, DESTRUCTIVE, HUMAN_ONLY } from "./tool-definition.ts";
import { OptionalBoardId } from "./tool-schemas.ts";

export const boardFeedTool = defineTool({
  name: "board_feed",
  title: "Board feed",
  description:
    "List recently updated cards from all unsettled boards, newest first. Use each item's boardId and cardId to read it.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    limit: FeedQuery.fields.limit.annotate({ description: "Maximum cards to return, 1-100.", default: 30 }),
  }),
  run: async (a, _h, caller, workspace) => jsonResult(await workspace.feed(a, caller)),
});

export const boardHistoryTool = defineBoardTool({
  name: "board_history",
  title: "Board history",
  description:
    "List this board's snapshots, newest first, with commit SHA, message, author, time, head status and the card id of a card write. A human can restore a snapshot with restore_board.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    limit: BoardHistoryQuery.fields.limit.annotate({ description: "Maximum snapshots to return, 1-100.", default: 40 }),
  }),
  run: async (a, h, caller) => jsonResult({ snapshots: await h.boardHistory(a, caller) }),
});

export const restoreBoardTool = defineBoardTool({
  name: "restore_board",
  title: "Restore board",
  description:
    "Human only. Restore the selected board from a board_history SHA in a new commit. This affects the whole board. Use revert_card for one card.",
  hints: DESTRUCTIVE,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    targetSha: RestoreBoardRequest.fields.targetSha.annotate({
      description: "Commit sha of the snapshot to restore, from board_history.",
      examples: ["3f2a9c1"],
    }),
  }),
  recover: { ...HUMAN_ONLY, not_found: "Call board_history to pick a valid targetSha." },
  run: async (a, h, caller) => jsonResult(await h.restoreBoard(a, caller)),
});
