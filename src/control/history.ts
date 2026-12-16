import { Effect } from "effect";
import type { BoardHistoryQuery, Caller, RestoreBoardRequest } from "../domain/api.ts";
import { NotFoundError } from "../ports/errors.ts";
import { BoardStore } from "../ports/board-store.ts";
import { commitAndPublish, requireHuman, requireScope } from "./feedback.ts";

const DEFAULT_BOARD_HISTORY_LIMIT = 40;

/** Activity drawer feed: board-level snapshots, newest first. */
export const getBoardHistory = Effect.fn(function* (query: BoardHistoryQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  return yield* store.boardHistory(query.limit ?? DEFAULT_BOARD_HISTORY_LIMIT);
});

/** Human-only: restores the whole board to `targetSha` in a new commit, so the restore itself can be undone. */
export const restoreBoard = Effect.fn(function* (req: RestoreBoardRequest, caller: Caller) {
  yield* requireHuman(caller, "restore board snapshots");
  const store = yield* BoardStore;
  const restored = yield* commitAndPublish(
    store.restoreBoard,
    [req.targetSha, caller.instance],
    "board.restored",
    caller,
    (r) => r && { seq: r.seq, cardId: null, markId: null },
  );
  if (restored === null) {
    return yield* new NotFoundError({
      message: `Snapshot ${req.targetSha} is not in this board's history. Call GET /v1/board/history first.`,
    });
  }
  return restored;
});
