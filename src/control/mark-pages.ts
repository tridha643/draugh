import { Effect } from "effect";
import type { Caller, ListMarksQuery } from "../domain/api.ts";
import { markAuthorKind, type MarkRecord } from "../domain/mark-record.ts";
import type { BoardSummary } from "../domain/board.ts";
import { decodeMarkCursor, encodeMarkCursor, type MarkCursor } from "../domain/projection.ts";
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

const matchesStatus = (mark: MarkRecord, query: MarkQuery): boolean => {
  const status = query.status ?? "open";
  return status === "all" || mark.status === status;
};

const compareIds = (a: MarkRecord["id"], b: MarkRecord["id"]): number => Number(a.slice(1)) - Number(b.slice(1));

const afterCursor = (mark: MarkRecord, cursor: MarkCursor): boolean =>
  mark.seq > cursor.seq || (mark.seq === cursor.seq && cursor.id !== null && compareIds(mark.id, cursor.id) > 0);

const matchesQuery = (mark: MarkRecord, query: MarkQuery, cursor: MarkCursor): boolean =>
  matchesStatus(mark, query) &&
  (query.cardId === undefined || mark.target.cardId === query.cardId) &&
  (query.authorKind === undefined || markAuthorKind(mark) === query.authorKind) &&
  afterCursor(mark, cursor);

const resolveMarkCursor = (query: MarkQuery): Effect.Effect<MarkCursor, BadRequestError> => {
  if (query.cursor === undefined || query.cursor === "") return Effect.succeed({ seq: query.since ?? 0, id: null });
  const decoded = decodeMarkCursor(query.cursor);
  if (decoded === null) {
    return Effect.fail(
      new BadRequestError({
        message: "invalid pagination cursor",
        issues: [{ path: "cursor", message: "invalid cursor token" }],
      }),
    );
  }
  return Effect.succeed(decoded);
};

const computeMarkPage = (board: BoardSummary, query: MarkQuery, cursor: MarkCursor, limit: number): CachedMarkPage => {
  const matched = board.marks
    .filter((mark) => matchesQuery(mark, query, cursor))
    .toSorted((a, b) => a.seq - b.seq || compareIds(a.id, b.id));
  let end = limit;
  const boundary = matched[limit - 1];
  if (query.cursor === undefined && boundary) {
    while (matched[end]?.seq === boundary.seq) end += 1;
  }
  const items = matched.slice(0, end).map(markSummaryView);
  const overflow = matched[end];
  const nextSeq = overflow === undefined ? board.seq : overflow.seq - 1;
  if (query.cursor === undefined) return { items, nextSeq };
  return { items, nextSeq, nextCursor: overflow && boundary ? encodeMarkCursor(boundary) : null };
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
  const cursor = yield* resolveMarkCursor(query);
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const limit = query.limit ?? DEFAULT_MARK_LIMIT;
  return query.cursor === undefined
    ? cachedMarkPage(board, query, cursor, limit)
    : computeMarkPage(board, query, cursor, limit);
});
