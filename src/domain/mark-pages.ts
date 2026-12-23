import type { ListMarksQuery } from "./api.ts";
import type { BoardSummary } from "./board.ts";
import { markAuthorKind, type MarkRecord } from "./mark-record.ts";
import { decodeMarkCursor, encodeMarkCursor, type MarkCursor } from "./projection.ts";

type MarkQuery = typeof ListMarksQuery.Type;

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

export const resolveMarkCursor = (query: MarkQuery): MarkCursor | null =>
  query.cursor === undefined || query.cursor === ""
    ? { seq: query.since ?? 0, id: null }
    : decodeMarkCursor(query.cursor);

export const selectMarkPage = (
  board: Pick<BoardSummary, "marks" | "seq">,
  query: MarkQuery,
  cursor: MarkCursor,
  limit: number,
) => {
  const matched = board.marks
    .filter((mark) => matchesQuery(mark, query, cursor))
    .toSorted((a, b) => a.seq - b.seq || compareIds(a.id, b.id));
  let end = limit;
  const boundary = matched[limit - 1];
  if (query.cursor === undefined && boundary) {
    while (matched[end]?.seq === boundary.seq) end += 1;
  }
  const marks = matched.slice(0, end);
  const overflow = matched[end];
  const nextSeq = overflow === undefined ? board.seq : overflow.seq - 1;
  const continuation =
    query.cursor === undefined
      ? { nextSeq }
      : { nextSeq, nextCursor: overflow && boundary ? encodeMarkCursor(boundary) : null };
  return { marks, truncated: overflow !== undefined, continuation };
};
