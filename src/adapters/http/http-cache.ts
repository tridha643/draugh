import { hash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

export interface LruLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export interface LruCache<K, V> {
  readonly get: (key: K) => V | undefined;
  readonly set: (key: K, value: V) => void;
}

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

export const strongEtag = (body: Uint8Array): string => `"${hash("sha256", body, "base64url").slice(0, 22)}"`;

const opaqueTag = (tag: string): string => (tag.startsWith("W/") ? tag.slice(2) : tag);

export const etagMatches = (header: string | null, etag: string): boolean => {
  if (header === null) return false;
  const target = opaqueTag(etag);
  return header.split(",").some((raw) => {
    const tag = raw.trim();
    return tag === "*" || opaqueTag(tag) === target;
  });
};

export type ContentEncoding = "br" | "gzip";

const COMPRESSIBLE_EXTS: ReadonlySet<string> = new Set([".js", ".css", ".html", ".svg", ".json"]);

export const isCompressibleExt = (ext: string): boolean => COMPRESSIBLE_EXTS.has(ext.toLowerCase());

const acceptsToken = (header: string, token: ContentEncoding): boolean =>
  header
    .toLowerCase()
    .split(",")
    .some((part) => {
      const [name, ...params] = part.trim().split(";");
      if (name?.trim() !== token) return false;
      const quality = params.find((param) => param.trim().startsWith("q="));
      return quality === undefined || Number(quality.trim().slice(2)) > 0;
    });

export const preferredEncoding = (header: string | null): ContentEncoding | null => {
  if (header === null) return null;
  if (header === "gzip") return "gzip";
  if (header === "br") return "br";
  if (acceptsToken(header, "br")) return "br";
  if (acceptsToken(header, "gzip")) return "gzip";
  return null;
};

const BROTLI_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };
const GZIP_OPTS = { level: zlibConstants.Z_BEST_SPEED };
const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export const compressBody = (bytes: Buffer, encoding: ContentEncoding): Promise<Buffer> =>
  encoding === "br" ? brotliCompressAsync(bytes, BROTLI_OPTS) : gzipAsync(bytes, GZIP_OPTS);

export type EncodedCache = Partial<Record<ContentEncoding, Promise<Buffer>>>;

export const compressCached = (bytes: Buffer, encoding: ContentEncoding, encoded: EncodedCache): Promise<Buffer> => {
  const cached = encoded[encoding];
  if (cached !== undefined) return cached;
  const pending = compressBody(bytes, encoding);
  encoded[encoding] = pending;
  return pending;
};
