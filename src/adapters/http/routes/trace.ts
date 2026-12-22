import { TRACE_STEP_FIELDS } from "../../../domain/projection.ts";
import { ReadTraceQuery, SyncTraceRequest, type TraceView } from "../../../domain/trace.ts";
import { decodeRequestInput } from "../request-body.ts";
import type { AuthedCtx } from "../request-context.ts";
import { projectListFields, queryFieldMask, queryRecord, wantsNdjson } from "../request-params.ts";
import { memoJsonBuf, sendJson, sendJsonRaw, sendNdjson } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";

const traceBuf = memoJsonBuf<TraceView>();

const readTrace = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeRequestInput(ReadTraceQuery, queryRecord(ctx.url, ["limit", "cursor"]), "trace query");
  const fields = queryFieldMask(ctx.url, TRACE_STEP_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const view = await ctx.handlers.readTrace(query, ctx.caller);
  if (ndjson) return sendNdjson(ctx.res, projectListFields(view.steps, fields));
  if (fields !== null) return sendJson(ctx.res, 200, { ...view, steps: projectListFields(view.steps, fields) });
  sendJsonRaw(ctx.res, 200, traceBuf(view));
};

export const traceRoutes = {
  "GET /v1/trace": readTrace,
  "POST /v1/trace": jsonBodyRoute(200, SyncTraceRequest, (req, ctx) => ctx.handlers.syncTrace(req, ctx.caller)),
} satisfies AuthedRouteHandlers;
