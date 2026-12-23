import { Schema } from "effect";
import { ListMarksQuery } from "../../domain/api.ts";
import type { BoardSummary } from "../../domain/board.ts";
import { resolveMarkCursor, selectMarkPage } from "../../domain/mark-pages.ts";

const isQuery = Schema.is(Schema.Struct({ ...ListMarksQuery.fields, limit: Schema.optionalKey(Schema.Finite) }));

export const workerMarkPage = (board: Pick<BoardSummary, "marks" | "seq">, query: unknown) => {
  if (!isQuery(query)) return "invalid marks query";
  const cursor = resolveMarkCursor(query);
  if (cursor === null) return "invalid pagination cursor";
  const limit = Math.max(1, Math.min(500, Math.trunc(query.limit || 100)));
  return selectMarkPage(board, query, cursor, limit);
};
