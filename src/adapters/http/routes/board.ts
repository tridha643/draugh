import { BoardHistoryQuery, BoardSnapshotQuery, RestoreBoardRequest, SetPaletteRequest } from "../../../domain/api.ts";
import type { CardId } from "../../../domain/board.ts";
import { BOARD_FIELDS } from "../../../domain/projection.ts";
import type { BoardListView } from "../../../domain/views.ts";
import type { BoardId } from "../../../domain/workspace.ts";
import { activeRenderSigner, boardQuery } from "../board-scope.ts";
import {
  type CacheStatus,
  compressBody,
  compressCached,
  etagMatches,
  preferredEncoding,
  strongEtag,
} from "../http-cache.ts";
import { DEFAULT_RENDER_TOKEN_TTL_MS } from "../render-token.ts";
import { decodeRequestInput } from "../request-body.ts";
import type { AuthedCtx, DeskHttpServerOptions } from "../request-context.ts";
import { headerValue, projectFields, queryFieldMask, queryRecord, wantsNdjson } from "../request-params.ts";
import { DEFAULT_SECURITY_HEADERS, sendJsonRaw, sendNdjson } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";
import type { BoardSnapshotEntry } from "../server-caches.ts";

const sandboxCardUrl = (
  sandboxOrigin: string,
  boardId: BoardId,
  cardId: CardId,
  signRenderToken: DeskHttpServerOptions["signRenderToken"],
): string => {
  const query = boardQuery(boardId);
  const url = `${sandboxOrigin}/s/${cardId}${query}`;
  if (!signRenderToken) return url;
  const token = signRenderToken({ boardId, cardId });
  return `${url}${query ? "&" : "?"}rt=${encodeURIComponent(token)}`;
};

/** Web UI shape: cards point at their `/s/:id` render URL (`apiUrl` keeps the API path) and `marks` mirrors `openMarks`. */
const boardForWeb = (
  view: BoardListView,
  sandboxOrigin: string,
  boardId: BoardId,
  signRenderToken: DeskHttpServerOptions["signRenderToken"],
) => ({
  ...view,
  cards: view.cards.map((card) => ({
    ...card,
    url: sandboxCardUrl(sandboxOrigin, boardId, card.id, signRenderToken),
    apiUrl: card.url,
  })),
  marks: view.openMarks,
});

export const EMPTY_BOARD_QUERY: typeof BoardSnapshotQuery.Type = {};

const webBoard = (view: BoardListView, opts: DeskHttpServerOptions, boardId: BoardId, readonly: boolean) => {
  const body = boardForWeb(view, opts.sandboxOrigin, boardId, activeRenderSigner(opts));
  return readonly ? { ...body, readonly: true } : body;
};

/** The store memoizes `view` per board state, so reference equality is exact invalidation until render tokens age. */
const boardSnapshot = (
  { caches, opts, boardId }: AuthedCtx,
  view: BoardListView,
  readonly: boolean,
): readonly [BoardSnapshotEntry, CacheStatus] => {
  const now = (opts.now ?? Date.now)();
  const key = readonly ? `read:${boardId}` : boardId;
  const cached = caches.boards.get(key);
  if (cached?.view === view && cached.expiresAt > now) return [cached, "hit"];
  const body = Buffer.from(JSON.stringify(webBoard(view, opts, boardId, readonly)), "utf8");
  const expiresAt =
    activeRenderSigner(opts) === undefined
      ? Number.POSITIVE_INFINITY
      : now + Math.floor((opts.renderTokenTtlMs ?? DEFAULT_RENDER_TOKEN_TTL_MS) / 2);
  const entry: BoardSnapshotEntry = { view, body, etag: strongEtag(body), expiresAt, encoded: {} };
  caches.boards.set(key, entry);
  return [entry, "miss"];
};

/** `private`: the body depends on the caller's scopes; `no-cache`: revalidate with `If-None-Match` every load. */
const BOARD_CACHE_CONTROL = "private, no-cache";

/** Incremental reads still include the canvas. Compress large replies without retaining per-cursor bodies. */
const sendPartialBoard = async ({ req, res }: AuthedCtx, payload: unknown) => {
  const body = Buffer.from(JSON.stringify(payload));
  const headers = { "Cache-Control": BOARD_CACHE_CONTROL, Vary: "Accept-Encoding" };
  const encoding = body.length < 1024 ? null : preferredEncoding(headerValue(req, "accept-encoding"));
  if (encoding === null) return sendJsonRaw(res, 200, body, headers);
  sendJsonRaw(res, 200, await compressBody(body, encoding), { ...headers, "Content-Encoding": encoding });
};

const board = async (ctx: AuthedCtx): Promise<void> => {
  const { url, req, res, opts, caller, handlers, boardId } = ctx;
  const query =
    url.rawQuery === ""
      ? EMPTY_BOARD_QUERY
      : decodeRequestInput(BoardSnapshotQuery, queryRecord(url, ["since"]), "board query");
  const fields = queryFieldMask(url, BOARD_FIELDS);
  const view = await handlers.snapshot(query, caller);
  const readonly = !caller.scopes.has("write");
  if (fields !== null || query.since !== undefined) {
    const payload = webBoard(view, opts, boardId, readonly);
    return sendPartialBoard(ctx, fields === null ? payload : projectFields(payload, fields));
  }
  const [snapshot, status] = boardSnapshot(ctx, view, readonly);
  const headers = {
    ETag: snapshot.etag,
    "Cache-Control": BOARD_CACHE_CONTROL,
    "X-Desk-Cache": status,
    Vary: "Accept-Encoding",
  };
  if (etagMatches(headerValue(req, "if-none-match"), snapshot.etag)) {
    res.writeHead(304, { ...DEFAULT_SECURITY_HEADERS, ...headers });
    res.end();
    return;
  }
  const encoding = preferredEncoding(headerValue(req, "accept-encoding"));
  const body = encoding === null ? snapshot.body : await compressCached(snapshot.body, encoding, snapshot.encoded);
  sendJsonRaw(res, 200, body, encoding === null ? headers : { ...headers, "Content-Encoding": encoding });
};

const boardHistory = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeRequestInput(BoardHistoryQuery, queryRecord(ctx.url, ["limit"]), "board history query");
  if (wantsNdjson(ctx)) return sendNdjson(ctx.res, await ctx.handlers.boardHistory(query, ctx.caller));
  const { head } = await ctx.handlers.snapshot(EMPTY_BOARD_QUERY, ctx.caller);
  const key = `${ctx.boardId}:${String(head)}:${String(query.limit)}`;
  const cached = ctx.caches.boardHistory.get(key);
  if (cached !== undefined) return sendJsonRaw(ctx.res, 200, cached, { "X-Desk-Cache": "hit" });
  const body = Buffer.from(JSON.stringify({ snapshots: await ctx.handlers.boardHistory(query, ctx.caller) }), "utf8");
  ctx.caches.boardHistory.set(key, body);
  sendJsonRaw(ctx.res, 200, body, { "X-Desk-Cache": "miss" });
};

const setPalette = jsonBodyRoute(200, SetPaletteRequest, (req, ctx: AuthedCtx) =>
  ctx.handlers.setPalette(req, ctx.caller),
);

export const boardRoutes = {
  "GET /v1/board": board,
  "PUT /v1/palette": setPalette,
  "PUT /v1/board/palette": setPalette,
  "GET /v1/board/history": boardHistory,
  "POST /v1/board/restore": jsonBodyRoute(200, RestoreBoardRequest, (req, ctx) =>
    ctx.handlers.restoreBoard(req, ctx.caller),
  ),
} satisfies AuthedRouteHandlers;
