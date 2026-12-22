import type { IncomingMessage } from "node:http";
import {
  CardHistoryQuery,
  CreateInstancesRequest,
  ForkCardRequest,
  IngestXRequest,
  PatchFrameRequest,
  PutCardRequest,
  RevertCardRequest,
} from "../../../domain/api.ts";
import { type CardId, parseCardId } from "../../../domain/board-ids.ts";
import { PALETTES } from "../../../domain/board-values.ts";
import { cardMarkdown } from "../../../domain/markdown-export.ts";
import { CARD_DETAIL_FIELDS, splitCsv } from "../../../domain/projection.ts";
import { SNAPSHOT_SCALES } from "../../../domain/snapshot-scale.ts";
import type { CardDetailView } from "../../../domain/views.ts";
import { BadRequestError } from "../../../ports/errors.ts";
import { publicOrigin } from "../access.ts";
import { activeRenderSigner, boardQuery } from "../board-scope.ts";
import { permalinkCsp, permalinkHtml } from "../permalink.ts";
import { decodeRequestInput, jsonRecordOf, readJsonRecord } from "../request-body.ts";
import type { AuthedCtx } from "../request-context.ts";
import {
  cardIdParam,
  headerValue,
  idempotencyFields,
  orNotFound,
  projectFields,
  projectListFields,
  queryFieldMask,
  queryFlag,
  queryRecord,
  wantsNdjson,
  withIdempotencyHeader,
} from "../request-params.ts";
import type { ParsedUrl } from "../request-url.ts";
import { memoJsonBuf, sendJson, sendJsonRaw, sendNdjson, sendPng, sendResponseBody } from "../responses.ts";
import { withCardDiagnostics } from "../../card-render/markdown-card.ts";
import type { AuthedRouteHandlers } from "../route-handlers.ts";
import { EMPTY_BOARD_QUERY } from "./board.ts";

const MAX_BATCH_CARD_IDS = 50;

const parseBatchCardIds = (url: ParsedUrl): ReadonlyArray<CardId> => {
  const raw = url.searchParams().get("ids");
  const parts = raw === null ? [] : splitCsv(raw);
  if (parts.length === 0 || parts.length > MAX_BATCH_CARD_IDS) {
    throw new BadRequestError({
      message: `ids must contain between 1 and ${MAX_BATCH_CARD_IDS} card ids`,
      issues: [{ path: "ids", message: `expected 1..${MAX_BATCH_CARD_IDS} card ids` }],
    });
  }
  const ids: Array<CardId> = [];
  for (const part of parts) {
    const parsed = parseCardId(part);
    if (parsed === null) {
      throw new BadRequestError({
        message: `invalid card id '${part}'`,
        issues: [{ path: "ids", message: `invalid card id '${part}'` }],
      });
    }
    ids.push(parsed);
  }
  return ids;
};

const EMPTY_CARD_OPTS = {};

const RAW_CARD_OPTS = { raw: true };

const cardDetailBuf = memoJsonBuf<CardDetailView>();

const MAX_MARKDOWN_URLS = 8;

const cardMarkdownCache = new WeakMap<CardDetailView, Map<string, Buffer>>();

const cardMarkdownBuf = (detail: CardDetailView, liveUrl: string): Buffer => {
  let byUrl = cardMarkdownCache.get(detail);
  const cached = byUrl?.get(liveUrl);
  if (cached !== undefined) return cached;
  const buf = Buffer.from(cardMarkdown(detail, { liveUrl }), "utf8");
  if (byUrl === undefined) {
    byUrl = new Map();
    cardMarkdownCache.set(detail, byUrl);
  }
  if (byUrl.size < MAX_MARKDOWN_URLS) byUrl.set(liveUrl, buf);
  return buf;
};

const getCards = async (ctx: AuthedCtx): Promise<void> => {
  const ids = parseBatchCardIds(ctx.url);
  const fields = queryFieldMask(ctx.url, CARD_DETAIL_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const opts = queryFlag(ctx.url, "raw") ? RAW_CARD_OPTS : EMPTY_CARD_OPTS;
  const batch = await ctx.handlers.getCards(ids, opts, ctx.caller);
  const items = projectListFields(batch.items, fields);
  if (ndjson) return sendNdjson(ctx.res, items);
  sendJson(ctx.res, 200, { items, missing: batch.missing });
};

const oneOf = <T extends string | number>(ctx: AuthedCtx, name: string, allowed: ReadonlyArray<T>): T | undefined => {
  const raw = ctx.url.searchParams().get(name);
  if (raw === null) return undefined;
  const value = allowed.find((option) => String(option) === raw);
  if (value === undefined)
    throw new BadRequestError({ message: `${name} must be one of ${allowed.join(", ")}`, issues: [] });
  return value;
};

// why: a Card that has just grown on screen asks for its new picture before its new size is saved.
const snapshotSize = (ctx: AuthedCtx) => {
  const raw = ctx.url.searchParams().get("size");
  if (raw === null) return undefined;
  const match = /^(\d{1,6})x(\d{1,6})$/.exec(raw);
  if (match === null)
    throw new BadRequestError({ message: "size must be a width and height like 640x480", issues: [] });
  return { w: Number(match[1]), h: Number(match[2]) };
};

const snapshotView = (ctx: AuthedCtx) => ({
  size: snapshotSize(ctx),
  palette: oneOf(ctx, "palette", PALETTES),
  scale: oneOf(ctx, "scale", SNAPSHOT_SCALES),
});

const getCard = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  if (queryFlag(ctx.url, "png"))
    return sendPng(ctx.res, orNotFound(await ctx.handlers.getCardPng(id, snapshotView(ctx)), `card ${id} has no PNG`));
  const fields = queryFieldMask(ctx.url, CARD_DETAIL_FIELDS);
  const opts = queryFlag(ctx.url, "raw") ? RAW_CARD_OPTS : EMPTY_CARD_OPTS;
  const detail = orNotFound(await ctx.handlers.getCard(id, opts, ctx.caller), `card ${id} not found`);
  const headers = { "X-Desk-Base-Version": detail.baseVersion };
  if (fields !== null) return sendJson(ctx.res, 200, projectFields(detail, fields), headers);
  sendJsonRaw(ctx.res, 200, cardDetailBuf(detail), headers);
};

const getCardMarkdown = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const detail = orNotFound(await ctx.handlers.getCard(id, RAW_CARD_OPTS, ctx.caller), `card ${id} not found`);
  const liveUrl = `${ctx.opts.sandboxOrigin}/s/${id}${boardQuery(ctx.boardId)}`;
  sendResponseBody(ctx.res, 200, "text/markdown; charset=utf-8", cardMarkdownBuf(detail, liveUrl));
};

const ETAG_QUOTES_RE = /^(?:W\/)?"?([^"]*)"?$/;

const preconditionFields = (req: IncomingMessage) => {
  if (headerValue(req, "if-none-match") === "*") return { baseVersion: null };
  const ifMatch = headerValue(req, "if-match");
  return ifMatch === null ? {} : { baseVersion: ETAG_QUOTES_RE.exec(ifMatch)?.[1] ?? ifMatch };
};

const putCard = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const merged = {
    ...jsonRecordOf(await readJsonRecord(ctx.req)),
    ...preconditionFields(ctx.req),
    ...idempotencyFields(ctx.req),
  };
  if (!("baseVersion" in merged)) {
    throw new BadRequestError({
      message: "send If-Match: <baseVersion> to update, or If-None-Match: * to create",
      issues: [{ path: "baseVersion", message: "missing precondition" }],
    });
  }
  const req = decodeRequestInput(PutCardRequest, merged, "card write");
  sendJson(ctx.res, 200, await ctx.handlers.putCard(id, req, ctx.caller, withCardDiagnostics));
};

const patchFrame = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const req = decodeRequestInput(PatchFrameRequest, await readJsonRecord(ctx.req), "frame patch");
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.patchCardFrame(id, req, ctx.caller), `card ${id} not found`));
};

const deleteCard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.deleteCard(cardIdParam(ctx), ctx.caller));

const cardHistory = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const query = decodeRequestInput(CardHistoryQuery, queryRecord(ctx.url, ["limit"]), "history query");
  if (wantsNdjson(ctx)) {
    const revisions = orNotFound(await ctx.handlers.cardHistory(id, query), `card ${id} not found`);
    return sendNdjson(ctx.res, revisions);
  }
  const { head } = await ctx.handlers.snapshot(EMPTY_BOARD_QUERY, ctx.caller);
  const key = `${ctx.boardId}:${id}:${String(head)}:${String(query.limit)}`;
  const cached = ctx.caches.cardHistory.get(key);
  if (cached !== undefined) return sendJsonRaw(ctx.res, 200, cached);
  const revisions = orNotFound(await ctx.handlers.cardHistory(id, query), `card ${id} not found`);
  const body = Buffer.from(JSON.stringify({ id, revisions }), "utf8");
  ctx.caches.cardHistory.set(key, body);
  sendJsonRaw(ctx.res, 200, body);
};

const revertCard = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeRequestInput(RevertCardRequest, await withIdempotencyHeader(ctx), "revert");
  sendJson(ctx.res, 200, await ctx.handlers.revertCard(req, ctx.caller));
};

const forkCard = async (ctx: AuthedCtx): Promise<void> => {
  const body = { ...(await withIdempotencyHeader(ctx)), sourceId: cardIdParam(ctx) };
  sendJson(ctx.res, 200, await ctx.handlers.forkCard(decodeRequestInput(ForkCardRequest, body, "fork"), ctx.caller));
};

const createInstances = async (ctx: AuthedCtx): Promise<void> => {
  const body = { ...(await withIdempotencyHeader(ctx)), sourceId: cardIdParam(ctx) };
  const req = decodeRequestInput(CreateInstancesRequest, body, "instances");
  sendJson(ctx.res, 200, await ctx.handlers.createInstances(req, ctx.caller));
};

const ingestX = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeRequestInput(IngestXRequest, await withIdempotencyHeader(ctx), "ingest");
  sendJson(ctx.res, 200, await ctx.handlers.ingestX(req, ctx.caller));
};

const permalink = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const card = orNotFound(await ctx.handlers.getCard(id, EMPTY_CARD_OPTS, ctx.caller), `card ${id} not found`);
  const sign = activeRenderSigner(ctx.opts);
  const origin = publicOrigin(ctx.req, ctx.opts.trustProxy);
  const sandboxOrigin = ctx.opts.sandbox === undefined ? ctx.opts.sandboxOrigin : origin;
  const html = permalinkHtml({
    id,
    title: card.title,
    kind: card.kind,
    publicBase: `${origin}${ctx.caches.basePath}`,
    sandboxOrigin,
    boardQuery: boardQuery(ctx.boardId),
    renderToken: sign?.({ boardId: ctx.boardId, cardId: id }),
  });
  sendResponseBody(ctx.res, 200, "text/html; charset=utf-8", html, {
    "Content-Security-Policy": permalinkCsp(sandboxOrigin),
    "Referrer-Policy": "no-referrer",
  });
};

export const cardRoutes = {
  "POST /v1/test-card": async (ctx) => sendJson(ctx.res, 200, await ctx.handlers.sendTestCard(ctx.caller)),
  "GET /v1/cards": getCards,
  "GET /v1/cards/:id": getCard,
  "PUT /v1/cards/:id": putCard,
  "DELETE /v1/cards/:id": deleteCard,
  "PATCH /v1/cards/:id/frame": patchFrame,
  "GET /v1/cards/:id/history": cardHistory,
  "GET /v1/cards/:id/markdown": getCardMarkdown,
  "POST /v1/cards/revert": revertCard,
  "POST /v1/cards/:id/fork": forkCard,
  "POST /v1/cards/:id/instances": createInstances,
  "POST /v1/ingest/x": ingestX,
  "GET /p/:id": permalink,
} satisfies AuthedRouteHandlers;
