import {
  AckMarkRequest,
  CreateMarkRequest,
  type DeskApiHandlers,
  ListMarksQuery,
  UpdateMarkRequest,
} from "../../../domain/api.ts";
import { type MarkId, parseMarkId } from "../../../domain/board.ts";
import { MARK_SUMMARY_FIELDS } from "../../../domain/projection.ts";
import { BadRequestError } from "../../../ports/errors.ts";
import { decodeRequestInput, readJsonBody } from "../request-body.ts";
import type { AuthedCtx, RequestCtx } from "../request-context.ts";
import {
  decodePathParam,
  orNotFound,
  projectListFields,
  queryFieldMask,
  queryRecord,
  wantsNdjson,
  withIdempotencyHeader,
} from "../request-params.ts";
import { memoJsonBuf, sendJson, sendJsonRaw, sendNdjson, sendPng } from "../responses.ts";
import type { AuthedRouteHandlers } from "../route-handlers.ts";

const MAX_MARK_WAIT_SECONDS = 60;

const markIdParam = (ctx: RequestCtx): MarkId => {
  const id = parseMarkId(decodePathParam(ctx.params["id"]));
  if (id === null)
    throw new BadRequestError({ message: "invalid mark id", issues: [{ path: "id", message: "expected m<number>" }] });
  return id;
};

const marksBuf = memoJsonBuf<Awaited<ReturnType<DeskApiHandlers["listMarks"]>>>();

/** Fractional seconds clamped to `0..max`; anything unparseable means no wait. */
const waitSecondsOf = (raw: string, max: number): number => Math.min(Math.max(Number(raw) || 0, 0), max);

/** `?wait=N` long-polls for undelivered marks, holding a connection slot until it settles or the client leaves. */
const waitForFeedback = async ({ res, handlers, caller, gate }: AuthedCtx, raw: string): Promise<void> => {
  if (res.destroyed) return;
  const release = gate.acquire();
  const abandoned = new AbortController();
  res.on("close", () => abandoned.abort());
  try {
    sendJson(
      res,
      200,
      await handlers.waitForFeedback(waitSecondsOf(raw, MAX_MARK_WAIT_SECONDS), caller, abandoned.signal),
    );
  } finally {
    release();
  }
};

const listMarks = async (ctx: AuthedCtx): Promise<void> => {
  const { url, res, handlers, caller } = ctx;
  const wait = url.rawQuery === "" ? null : url.searchParams().get("wait");
  if (wait !== null) return waitForFeedback(ctx, wait);
  const query = decodeRequestInput(
    ListMarksQuery,
    queryRecord(url, ["status", "cardId", "since", "limit", "authorKind", "cursor"]),
    "marks query",
  );
  const fields = queryFieldMask(url, MARK_SUMMARY_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const page = await handlers.listMarks(query, caller);
  if (ndjson) return sendNdjson(res, projectListFields(page.items, fields));
  if (fields !== null) return sendJson(res, 200, { ...page, items: projectListFields(page.items, fields) });
  sendJsonRaw(res, 200, marksBuf(page));
};

const createMark = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeRequestInput(CreateMarkRequest, await withIdempotencyHeader(ctx), "mark");
  sendJson(ctx.res, 201, await ctx.handlers.createMark(req, ctx.caller));
};

const markCrop = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  sendPng(ctx.res, orNotFound(await ctx.handlers.getMarkCropPng(id), `mark ${id} not found`));
};

const replyMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  const req = await readJsonBody(ctx, AckMarkRequest);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.ackMark(id, req, ctx.caller), `mark ${id} not found`));
};

const updateMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  const req = await readJsonBody(ctx, UpdateMarkRequest);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.updateMark(id, req, ctx.caller), `mark ${id} not found`));
};

const resolveMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.resolveMark(id, ctx.caller), `mark ${id} not found`));
};

export const markRoutes = {
  "GET /v1/marks": listMarks,
  "POST /v1/marks": createMark,
  "PATCH /v1/marks/:id": updateMark,
  "GET /v1/marks/:id/crop.png": markCrop,
  "POST /v1/marks/:id/reply": replyMark,
  "POST /v1/marks/:id/resolve": resolveMark,
} satisfies AuthedRouteHandlers;
