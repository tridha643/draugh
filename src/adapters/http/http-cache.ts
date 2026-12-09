import { createHash } from "node:crypto";

/** Bounds for an {@link LruCache}: whichever limit is hit first evicts the least recently used entries. */
export interface LruLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
}

/** Bounded in-memory cache with least-recently-used eviction, measured in entries and in bytes. */
export interface LruCache<K, V> {
  /** The cached value, now marked most recently used, or `undefined` on a miss. */
  readonly get: (key: K) => V | undefined;
  /** Stores `value`, evicting the oldest entries past the limits; a value larger than `maxBytes` is not kept. */
  readonly set: (key: K, value: V) => void;
}

/** `X-Desk-Cache` response header value: whether the body came from a server-side cache. */
export type CacheStatus = "hit" | "miss";

export const createLruCache = <K, V>(limits: LruLimits, sizeOf: (value: V) => number): LruCache<K, V> => {
  const entries = new Map<K, V>();
  let bytes = 0;
  const drop = (key: K, value: V): void => {
    entries.delete(key);
    bytes -= sizeOf(value);
  };
  const withinLimits = (): boolean => entries.size <= limits.maxEntries && bytes <= limits.maxBytes;
  const evict = (): void => {
    for (const [key, value] of entries) {
      if (withinLimits()) return;
      drop(key, value);
    }
  };
  return {
    get: (key) => {
      const value = entries.get(key);
      if (value === undefined) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set: (key, value) => {
      const old = entries.get(key);
      if (old !== undefined) drop(key, old);
      const size = sizeOf(value);
      if (size > limits.maxBytes) return;
      entries.set(key, value);
      bytes += size;
      evict();
    },
  };
};

/** Strong `ETag` for exact response bytes: a quoted 128-bit SHA-256 prefix. */
export const strongEtag = (body: Uint8Array): string =>
  `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;

const opaqueTag = (tag: string): string => (tag.startsWith("W/") ? tag.slice(2) : tag);

/** `If-None-Match` weak comparison (RFC 9110 §13.1.2): `*` or any listed tag equal to `etag`. */
export const etagMatches = (header: string | null, etag: string): boolean =>
  header !== null &&
  header.split(",").some((raw) => {
    const tag = raw.trim();
    return tag === "*" || opaqueTag(tag) === etag;
  });
