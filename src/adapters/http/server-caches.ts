import type { BoardListView } from "../../domain/views.ts";
import type { EncodedCache, LruCache } from "./http-cache.ts";

export interface StaticCacheEntry {
  readonly bytes: Buffer;
  readonly mtimeMs: number;
  readonly size: number;
  readonly etag: string;
  readonly mime: string;
  readonly compressible: boolean;
  readonly immutable: boolean;
  readonly encoded: EncodedCache;
}

/** One board's serialized `GET /v1/board` body, valid while the store hands back the same `view` and tokens stay fresh. */
export interface BoardSnapshotEntry {
  readonly view: BoardListView;
  readonly body: Buffer;
  readonly etag: string;
  readonly expiresAt: number;
  readonly encoded: EncodedCache;
}

export interface ServerCaches {
  /** Keyed by `boardId`, or `read:<boardId>` for read-only callers, so switching boards evicts nothing. */
  readonly boards: LruCache<string, BoardSnapshotEntry>;
  /** Keyed by `(boardId, head, limit)` so Activity drawer opens avoid repeated history queries. */
  readonly boardHistory: LruCache<string, Buffer>;
  /** Keyed by `(boardId, cardId, head, limit)` so repeated card history reads skip SQL scans. */
  readonly cardHistory: LruCache<string, Buffer>;
  readonly staticFiles: Map<string, StaticCacheEntry>;
  readonly webDistRoot: string | null;
  /** `normalizeBasePath(opts.basePath)`: `""` at the origin root. */
  readonly basePath: string;
  readonly rewriteIndex: (html: string) => string;
}
