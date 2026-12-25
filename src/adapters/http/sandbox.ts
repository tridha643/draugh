import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { PALETTES } from "../../domain/board-values.ts";
import { parseCardId, type CardId } from "../../domain/board-ids.ts";
import type { Palette } from "../../domain/board.ts";
import { DEFAULT_BOARD_ID, parseBoardId, type BoardId } from "../../domain/workspace.ts";
import { isTailnetOrLoopbackIp, type PublicReadMode } from "../../domain/env.ts";
import type { SandboxCard } from "../card-render/card-html.ts";
import { viaServe } from "./serve-socket.ts";
import { publicOrigin } from "./access.ts";
import type { RenderTokenScope } from "./render-token.ts";
import { compressCached, createLruCache, etagMatches, preferredEncoding, type CacheStatus } from "./http-cache.ts";
import {
  type SandboxCaches,
  type RenderedDocument,
  renderCachedDocument,
  RENDER_CACHE_LIMITS,
  BODY_CACHE_LIMITS,
} from "./sandbox-render-cache.ts";
import { cachedCsp } from "./sandbox-csp.ts";
import { SANDBOX_ASSETS } from "./sandbox-document.ts";
import { requestParentOrigins } from "./sandbox-origins.ts";

export interface SandboxServerDeps {
  readonly loadCard: (id: CardId, rev: string | null, board: BoardId) => Promise<SandboxCard | null>;
  readonly mainOrigin: string;
  readonly assetOrigin?: string;
  readonly tailnetOnly: boolean;
  readonly allowedParentOrigins?: ReadonlyArray<string>;
  readonly trustProxy?: boolean;
  readonly publicRead?: PublicReadMode;
  readonly verifyRenderToken?: (token: string, scope: RenderTokenScope) => boolean;
}

const DEFAULT_PALETTE: Palette = "night";

const parsePalette = (raw: string | null): Palette => PALETTES.find((palette) => palette === raw) ?? DEFAULT_PALETTE;

const sendPlain = (
  res: ServerResponse,
  status: number,
  text: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void => {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  });
  res.end(text);
};

interface SandboxRequest {
  readonly deps: SandboxServerDeps;
  readonly caches: SandboxCaches;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
}

const documentHeaders = (
  deps: SandboxServerDeps,
  cspCache: Map<string, string>,
  extraParentOrigins: ReadonlyArray<string>,
  etag: string,
  status: CacheStatus,
  externalAssetOrigin?: string,
) => ({
  "Content-Security-Policy": cachedCsp(cspCache, deps.mainOrigin, extraParentOrigins, externalAssetOrigin),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": (deps.publicRead ?? "off") === "off" ? "private, no-cache" : "no-cache",
  ETag: etag,
  "X-Desk-Cache": status,
  Vary: "Accept-Encoding",
});

const sendDocument = async (
  { req, res, deps, caches }: SandboxRequest,
  extraParentOrigins: ReadonlyArray<string>,
  [doc, status]: readonly [RenderedDocument, CacheStatus],
  externalAssetOrigin?: string,
): Promise<void> => {
  const headers = documentHeaders(deps, caches.csp, extraParentOrigins, doc.etag, status, externalAssetOrigin);
  if (etagMatches(req.headers["if-none-match"] ?? null, doc.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const encoding = preferredEncoding(req.headers["accept-encoding"] ?? null);
  const body = encoding === null ? doc.body : await compressCached(doc.body, encoding, doc.encoded);
  res.writeHead(200, {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.byteLength,
    ...(encoding === null ? {} : { "Content-Encoding": encoding }),
  });
  res.end(body);
};

const SANDBOX_PATH_RE = /^\/s\/(?<id>[^/]+)$/;
const SANDBOX_ASSET_RE = /^\/s\/_assets\/(?<file>[a-z0-9._-]+)$/;

const serveSandboxAsset = async ({ req, res }: SandboxRequest, filename: string): Promise<void> => {
  const asset = SANDBOX_ASSETS.byFilename.get(filename);
  if (asset === undefined) return sendPlain(res, 404, "asset not found");
  const baseHeaders = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ETag: asset.etag,
    Vary: "Accept-Encoding",
  };
  if (etagMatches(req.headers["if-none-match"] ?? null, asset.etag)) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }
  const encoding = preferredEncoding(req.headers["accept-encoding"] ?? null);
  const body = encoding === null ? asset.body : await compressCached(asset.body, encoding, asset.encoded);
  res.writeHead(200, {
    ...baseHeaders,
    "Content-Type": asset.contentType,
    "Content-Length": body.byteLength,
    ...(encoding === null ? {} : { "Content-Encoding": encoding }),
  });
  res.end(body);
};

const isAuthorizedCardRequest = (deps: SandboxServerDeps, url: URL, scope: RenderTokenScope): boolean => {
  if ((deps.publicRead ?? "off") !== "off") return true;
  const token = url.searchParams.get("rt");
  return token !== null && deps.verifyRenderToken !== undefined && deps.verifyRenderToken(token, scope);
};

const sandboxCardId = (pathname: string) => parseCardId(SANDBOX_PATH_RE.exec(pathname)?.groups?.["id"] ?? "");

const serveCard = async (request: SandboxRequest, url: URL): Promise<void> => {
  const { deps, caches, req, res } = request;
  const id = sandboxCardId(url.pathname);
  const board = parseBoardId(url.searchParams.get("board") ?? DEFAULT_BOARD_ID);
  if (id === null || board === null) return sendPlain(res, 404, "not found");
  const rev = url.searchParams.get("rev");
  if (!isAuthorizedCardRequest(deps, url, { boardId: board, cardId: id, rev })) {
    return sendPlain(res, 401, "unauthorized", { "Cache-Control": "no-store" });
  }
  const card = await deps.loadCard(id, rev, board);
  if (card === null) return sendPlain(res, 404, "card not found");
  const palette = parsePalette(url.searchParams.get("palette"));
  const extraParentOrigins = requestParentOrigins(req, deps);
  const externalAssetOrigin =
    url.searchParams.get("assets") === "external" ? publicOrigin(req, deps.trustProxy) : undefined;
  await sendDocument(
    request,
    extraParentOrigins,
    await renderCachedDocument(caches, card, palette, deps, extraParentOrigins, externalAssetOrigin),
    externalAssetOrigin,
  );
};

const fromTailnet = ({ socket }: IncomingMessage) =>
  viaServe(socket) || isTailnetOrLoopbackIp(socket.remoteAddress ?? "");

const routeSandbox = async (request: SandboxRequest): Promise<void> => {
  const { deps, req, res } = request;
  if (deps.tailnetOnly && !fromTailnet(req)) return sendPlain(res, 401, "tailnet or loopback only");
  if (req.method !== "GET") return sendPlain(res, 405, "method not allowed");
  const url = new URL(req.url ?? "/", "http://sandbox.invalid");
  if (url.pathname === "/health") return sendPlain(res, 200, "ok");
  const assetFile = SANDBOX_ASSET_RE.exec(url.pathname)?.groups?.["file"];
  if (assetFile !== undefined) return serveSandboxAsset(request, assetFile);
  return serveCard(request, url);
};

export const createSandboxServer = (deps: SandboxServerDeps): Server => {
  const caches: SandboxCaches = {
    docs: createLruCache(RENDER_CACHE_LIMITS, (doc) => doc.body.byteLength),
    bodies: createLruCache(BODY_CACHE_LIMITS, (html) => Buffer.byteLength(html)),
    csp: new Map(),
  };
  return createServer((req, res) => {
    routeSandbox({ deps, caches, req, res }).catch(() => sendPlain(res, 500, "internal error"));
  });
};
