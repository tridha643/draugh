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

export interface BoardSnapshotEntry {
  readonly view: BoardListView;
  readonly body: Buffer;
  readonly etag: string;
  readonly expiresAt: number;
  readonly encoded: EncodedCache;
}

export interface ServerCaches {
  readonly boards: LruCache<string, BoardSnapshotEntry>;
  readonly boardHistory: LruCache<string, Buffer>;
  readonly cardHistory: LruCache<string, Buffer>;
  readonly staticFiles: Map<string, StaticCacheEntry>;
  readonly webDistRoot: string | null;
  readonly basePath: string;
  readonly rewriteIndex: (html: string) => string;
}
