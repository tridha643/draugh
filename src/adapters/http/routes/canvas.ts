import { Schema } from "effect";
import {
  AnnotateRequest,
  CanvasDrawRequest,
  ConnectCardsRequest,
  ExplainWithPenRequest,
  FocusViewportRequest,
  MutateCanvasRequest,
  ReadAnnotationsQuery,
  SetCanvasRequest,
} from "../../../domain/api.ts";
import type { AnnotationsView } from "../../../domain/annotation-views.ts";
import { decodeRequestInput, readJsonRecord } from "../request-body.ts";
import type { AuthedCtx } from "../request-context.ts";
import { queryFlag, queryRecord } from "../request-params.ts";
import { memoJsonBuf, sendJson, sendJsonRaw } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";

const annotationsBuf = memoJsonBuf<AnnotationsView>();

const edgeRoute =
  (action: "connect" | "disconnect") =>
  async (ctx: AuthedCtx): Promise<void> => {
    const req = decodeRequestInput(ConnectCardsRequest, { ...(await readJsonRecord(ctx.req)), action }, "edge");
    sendJson(ctx.res, 200, await ctx.handlers.connectCards(req, ctx.caller));
  };

const AnnotationParams = Schema.Struct({
  ...ReadAnnotationsQuery.fields,
  ids: Schema.optionalKey(Schema.fromJsonString(ReadAnnotationsQuery.fields.ids)),
  bounds: Schema.optionalKey(Schema.fromJsonString(ReadAnnotationsQuery.fields.bounds)),
});

const annotations = async ({ url, res, handlers, caller }: AuthedCtx): Promise<void> => {
  const record = {
    ...queryRecord(url, ["cardId", "ids", "bounds", "limit"]),
    ...(queryFlag(url, "includeResolved") ? { includeResolved: true } : {}),
  };
  sendJsonRaw(
    res,
    200,
    annotationsBuf(
      await handlers.readAnnotations(decodeRequestInput(AnnotationParams, record, "annotations query"), caller),
    ),
  );
};

export const canvasRoutes = {
  "PUT /v1/board/canvas": jsonBodyRoute(200, SetCanvasRequest, (req, ctx) => ctx.handlers.setCanvas(req, ctx.caller)),
  "PATCH /v1/board/canvas": jsonBodyRoute(200, MutateCanvasRequest, (req, ctx) =>
    ctx.handlers.mutateCanvas(req, ctx.caller),
  ),
  "POST /v1/canvas/annotate": jsonBodyRoute(200, AnnotateRequest, (req, ctx) => ctx.handlers.annotate(req, ctx.caller)),
  "GET /v1/annotations": annotations,
  "POST /v1/edges": edgeRoute("connect"),
  "DELETE /v1/edges": edgeRoute("disconnect"),
  "POST /v1/canvas/primitives": jsonBodyRoute(200, CanvasDrawRequest, (req, ctx) =>
    ctx.handlers.drawCanvas(req, ctx.caller),
  ),
  "POST /v1/viewport/focus": jsonBodyRoute(200, FocusViewportRequest, (req, ctx) =>
    ctx.handlers.focusViewport(req, ctx.caller),
  ),
  "POST /v1/pen/explain": jsonBodyRoute(200, ExplainWithPenRequest, (req, ctx) =>
    ctx.handlers.explainWithPen(req, ctx.caller),
  ),
} satisfies AuthedRouteHandlers;
