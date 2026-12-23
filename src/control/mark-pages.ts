import { Effect } from "effect";
import type { Caller, ListMarksQuery } from "../domain/api.ts";
import { resolveMarkCursor, selectMarkPage } from "../domain/mark-pages.ts";
import type { BoardSummary } from "../domain/board.ts";
import type { MarkCursor } from "../domain/projection.ts";
import { markSummaryView, type MarkSummaryView } from "../domain/mark-views.ts";
import { BadRequestError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { requireScope } from "./feedback.ts";

const DEFAULT_MARK_LIMIT = 50;
const MAX_MARK_PAGE_CACHE_KEYS = 32;

type MarkQuery = typeof ListMarksQuery.Type;

interface CachedMarkPage {
  readonly items: ReadonlyArray<MarkSummaryView>;
  readonly nextSeq: number;
  readonly nextCursor?: string | null;
}

const markPageCache = new WeakMap<BoardSummary, Map<string, CachedMarkPage>>();

const markQueryKey = (query: MarkQuery, limit: number): string =>
  JSON.stringify([query.status ?? "open", query.cardId, query.authorKind, query.since ?? 0, limit]);

const computeMarkPage = (board: BoardSummary, query: MarkQuery, cursor: MarkCursor, limit: number): CachedMarkPage => {
  const { marks, continuation } = selectMarkPage(board, query, cursor, limit);
  return { items: marks.map(markSummaryView), ...continuation };
};

const cachedMarkPage = (board: BoardSummary, query: MarkQuery, cursor: MarkCursor, limit: number): CachedMarkPage => {
  const key = markQueryKey(query, limit);
  let byQuery = markPageCache.get(board);
  const cached = byQuery?.get(key);
  if (cached !== undefined) return cached;
  const result = computeMarkPage(board, query, cursor, limit);
  if (byQuery === undefined) {
    byQuery = new Map();
    markPageCache.set(board, byQuery);
  }
  if (byQuery.size !== MAX_MARK_PAGE_CACHE_KEYS) byQuery.set(key, result);
  return result;
};

export const listMarks = Effect.fn(function* (query: MarkQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  const cursor = resolveMarkCursor(query);
  if (cursor === null) {
    return yield* new BadRequestError({
      message: "invalid pagination cursor",
      issues: [{ path: "cursor", message: "invalid cursor token" }],
    });
  }
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const limit = query.limit ?? DEFAULT_MARK_LIMIT;
  return query.cursor === undefined
    ? cachedMarkPage(board, query, cursor, limit)
    : computeMarkPage(board, query, cursor, limit);
});
