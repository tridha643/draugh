import type { TraceStep } from "./trace.ts";
import type { BoardListView, CardDetailView, MarkSummaryView } from "./views.ts";
import type { FeedItem, WorkspaceView } from "./workspace.ts";

/** Allowed `?fields=` keys per read endpoint, compile-time checked against the wire views. */
export const BOARD_FIELDS: ReadonlySet<string> = new Set([
  ...([
    "head",
    "seq",
    "palette",
    "cards",
    "edges",
    "openMarks",
    "primitives",
    "ink",
    "frames",
  ] as const satisfies ReadonlyArray<keyof BoardListView>),
  "marks",
  "readonly",
]);

export const CARD_DETAIL_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "kind",
  "title",
  "frame",
  "baseVersion",
  "rev",
  "seq",
  "content",
  "truncated",
  "totalBytes",
  "rawUrl",
  "kits",
  "meta",
] as const satisfies ReadonlyArray<keyof CardDetailView>);

export const WORKSPACE_FIELDS: ReadonlySet<string> = new Set([
  "projects",
  "boards",
  "palette",
] as const satisfies ReadonlyArray<keyof WorkspaceView>);

export const FEED_ITEM_FIELDS: ReadonlySet<string> = new Set([
  "boardId",
  "boardName",
  "projectId",
  "cardId",
  "title",
  "kind",
  "author",
  "updatedAt",
] as const satisfies ReadonlyArray<keyof FeedItem>);

export const MARK_SUMMARY_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "seq",
  "status",
  "author",
  "authorKind",
  "text",
  "textTruncated",
  "tone",
  "noteSize",
  "target",
  "cardRev",
  "lineRange",
  "anchor",
  "strokeCount",
  "shapeCount",
  "seenBy",
  "replyCount",
  "latestReply",
  "replies",
  "cropUrl",
  "createdAt",
  "submittedAt",
  "resolvedAt",
] as const satisfies ReadonlyArray<keyof MarkSummaryView>);

export const TRACE_STEP_FIELDS: ReadonlySet<string> = new Set([
  "kind",
  "title",
  "detail",
  "timestamp",
  "status",
  "tool",
  "durationMs",
  "cardId",
  "source",
] as const satisfies ReadonlyArray<keyof TraceStep>);

export type FieldMaskResult =
  | { readonly ok: true; readonly fields: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string };

/** Splits a comma-separated query value into trimmed non-empty tokens. */
export const splitCsv = (raw: string): Array<string> =>
  raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

/** Parses comma-separated `?fields=` names and rejects empty or unknown field names. */
export const parseFieldMask = (raw: string, allowed: ReadonlySet<string>): FieldMaskResult => {
  const parts = splitCsv(raw);
  if (parts.length === 0) return { ok: false, message: "fields must list at least one field name" };
  const unique = [...new Set(parts)];
  const unknown = unique.filter((field) => !allowed.has(field));
  if (unknown.length !== 0) {
    return { ok: false, message: `unknown field(s): ${unknown.join(", ")}` };
  }
  return { ok: true, fields: unique };
};

/** Projects own defined properties of an object onto `fields`, preserving requested field order. */
export const pickEntries = (entries: ReadonlyArray<readonly [string, unknown]>, fields: ReadonlyArray<string>) => {
  const map = new Map(entries);
  return Object.fromEntries(
    fields.flatMap((field) => {
      const value = map.get(field);
      return value === undefined ? [] : [[field, value] as const];
    }),
  );
};

export interface FeedCursor {
  readonly updatedAt: string;
  readonly boardId: string;
  readonly cardId: string;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const encodeB64 = (value: string): string => Buffer.from(value, "utf8").toString("base64url");

const decodeB64 = (raw: string): string | null => {
  if (!BASE64URL_RE.test(raw)) return null;
  try {
    return Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return null;
  }
};

export const encodeFeedCursor = (item: Pick<FeedItem, "updatedAt" | "boardId" | "cardId">): string =>
  encodeB64(`${item.updatedAt}\0${item.boardId}\0${item.cardId}`);

export const decodeFeedCursor = (raw: string): FeedCursor | null => {
  const decoded = decodeB64(raw);
  if (decoded === null) return null;
  const parts = decoded.split("\0");
  if (parts.length !== 3) return null;
  const [updatedAt, boardId, cardId] = parts;
  if (!updatedAt || !boardId || !cardId) return null;
  return { updatedAt, boardId, cardId };
};

const NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/;

export const encodeIndexCursor = (index: number): string => encodeB64(String(index));

export const decodeIndexCursor = (raw: string): number | null => {
  const decoded = decodeB64(raw);
  if (decoded === null || !NON_NEG_INT_RE.test(decoded)) return null;
  const n = Number(decoded);
  return Number.isSafeInteger(n) ? n : null;
};
