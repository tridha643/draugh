import { Effect } from "effect";
import type { BoardHistoryQuery, Caller, RestoreBoardRequest } from "../domain/api.ts";
import { NotFoundError } from "../ports/errors.ts";
import { GitBoardStore } from "../ports/git-store.ts";
import { publishEvent, requireHuman, requireScope } from "./feedback.ts";

const DEFAULT_BOARD_HISTORY_LIMIT = 40;

/** Activity drawer feed: board-level snapshots, newest first. */
export const getBoardHistory = Effect.fn(function* (query: BoardHistoryQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* GitBoardStore;
  return yield* store.boardHistory(query.limit ?? DEFAULT_BOARD_HISTORY_LIMIT);
});

/** Human-only: restores the whole board to `targetSha` in a new commit, so the restore itself can be undone. */
export const restoreBoard = Effect.fn(function* (req: RestoreBoardRequest, caller: Caller) {
  yield* requireHuman(caller, "restore board snapshots");
  const store = yield* GitBoardStore;
  const restored = yield* store.restoreBoard(req.targetSha, caller.instance);
  if (restored === null) {
    return yield* new NotFoundError({
      message: `Snapshot ${req.targetSha} is not in this board's history. Call GET /v1/board/history first.`,
    });
  }
  yield* publishEvent("board.restored", caller, { seq: restored.seq, cardId: null, markId: null });
  return restored;
});
