import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { withBasePath } from "./access.ts";
import {
  type ContentEncoding,
  compressCached,
  etagMatches,
  isCompressibleExt,
  preferredEncoding,
} from "./http-cache.ts";
import { mimeTypeOf } from "./mime-types.ts";
import type { RequestCtx } from "./request-context.ts";
import { headerValue, orNotFound } from "./request-params.ts";
import { sendResponseBody } from "./responses.ts";
import type { ServerCaches, StaticCacheEntry } from "./server-caches.ts";

const MAX_STATIC_CACHE_ENTRIES = 64;

const resolveWithin = (root: string, name: string): string | null => {
  const path = resolve(root, name);
  return path.startsWith(`${root}${sep}`) ? path : null;
};

const putStaticCache = (
  cache: Map<string, StaticCacheEntry>,
  path: string,
  entry: StaticCacheEntry,
): StaticCacheEntry => {
  if (cache.size >= MAX_STATIC_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(path, entry);
  return entry;
};

/** `index.html` learns its public prefix, and that cards share its origin when `sandbox` is mounted there. */
export const createIndexRewriter =
  (basePath: string, sharedOrigin: boolean, login: boolean) =>
  (html: string): string => {
    const page = login ? html.replace("</head>", '<meta name="draugh-login" content="required"></head>') : html;
    const based = basePath === "" ? page : withBasePath(page, basePath);
    return sharedOrigin
      ? based.replace("</head>", "<script>window.__DRAUGH_SANDBOX_ORIGIN__=location.origin;</script></head>")
      : based;
  };

const readStaticEntry = async (
  path: string,
  name: string,
  rewriteIndex: ServerCaches["rewriteIndex"],
  immutable: boolean,
  existing: StaticCacheEntry | undefined,
): Promise<StaticCacheEntry | null> => {
  const info = await stat(path).catch(() => null);
  if (info === null || !info.isFile()) return null;
  if (existing !== undefined && existing.mtimeMs === info.mtimeMs && existing.size === info.size) return existing;
  const bytes = await readFile(path).catch(() => null);
  if (bytes === null) return null;
  const served = name === "index.html" ? Buffer.from(rewriteIndex(bytes.toString("utf8")), "utf8") : bytes;
  return {
    bytes: served,
    mtimeMs: info.mtimeMs,
    size: info.size,
    etag: `W/"${served.length}-${Math.trunc(info.mtimeMs)}"`,
    mime: mimeTypeOf(name),
    compressible: isCompressibleExt(extname(name)),
    immutable,
    encoded: {},
  };
};

const loadStaticCached = async (
  root: string,
  name: string,
  rewriteIndex: ServerCaches["rewriteIndex"],
  cache: Map<string, StaticCacheEntry>,
): Promise<StaticCacheEntry | null> => {
  const path = resolveWithin(root, name);
  if (path === null) return null;
  const immutable = name.startsWith("assets/");
  const existing = cache.get(path);
  if (immutable && existing !== undefined) return existing;
  const loaded = await readStaticEntry(path, name, rewriteIndex, immutable, existing);
  if (loaded === null) return null;
  return loaded === existing ? existing : putStaticCache(cache, path, loaded);
};

const IMMUTABLE_PUBLIC_CACHE = "public, max-age=31536000, immutable";

/** The trusted web UI never renders inside another origin's frame, so a hostile page cannot clickjack it. */
const UI_FRAME_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'self'",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
} as const;

const staticHeaders = (entry: StaticCacheEntry, encoding: ContentEncoding | null) => ({
  ...UI_FRAME_HEADERS,
  ETag: entry.etag,
  ...(entry.immutable ? { "Cache-Control": IMMUTABLE_PUBLIC_CACHE } : {}),
  ...(entry.compressible ? { Vary: "Accept-Encoding" } : {}),
  ...(encoding === null ? {} : { "Content-Encoding": encoding }),
});

export const serveStaticFile = async (ctx: RequestCtx, method: string): Promise<void> => {
  const root = ctx.caches.webDistRoot;
  const { pathname } = ctx.url;
  const name = /^\/(?:(?:login|approve)\/?)?$/.test(pathname) ? "index.html" : pathname.slice(1);
  const entry =
    root === null || method !== "GET"
      ? null
      : await loadStaticCached(root, name, ctx.caches.rewriteIndex, ctx.caches.staticFiles);
  const found = orNotFound(entry, `route not found: ${method} ${ctx.url.pathname}`);
  if (etagMatches(headerValue(ctx.req, "if-none-match"), found.etag)) {
    ctx.res.writeHead(304, staticHeaders(found, null));
    ctx.res.end();
    return;
  }
  const encoding = found.compressible ? preferredEncoding(headerValue(ctx.req, "accept-encoding")) : null;
  const body = encoding === null ? found.bytes : await compressCached(found.bytes, encoding, found.encoded);
  sendResponseBody(ctx.res, 200, found.mime, body, staticHeaders(found, encoding));
};
