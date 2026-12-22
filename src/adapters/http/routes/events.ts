import { RegisterWebhookRequest } from "../../../domain/api.ts";
import { NotFoundError } from "../../../ports/errors.ts";
import { rejectCrossOriginStream } from "../caller-auth.ts";
import { DEFAULT_HEARTBEAT_MS, formatSseFrame, pumpEvents, streamSince } from "../live-events.ts";
import type { AuthedCtx } from "../request-context.ts";
import { decodePathParam } from "../request-params.ts";
import { DEFAULT_SECURITY_HEADERS, sendJson } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";

const deleteWebhook = async (ctx: AuthedCtx): Promise<void> => {
  const id = decodePathParam(ctx.params["id"]);
  const out = await ctx.handlers.deleteWebhook(id, ctx.caller);
  if (!out.deleted) throw new NotFoundError({ message: `webhook ${id} not found` });
  sendJson(ctx.res, 200, out);
};

const stream = async (ctx: AuthedCtx): Promise<void> => {
  rejectCrossOriginStream(ctx.req, ctx.opts.allowedOrigins, "cross-origin event streams are not accepted");
  if (ctx.res.destroyed) return;
  const release = ctx.gate.acquire();
  ctx.res.writeHead(200, {
    ...DEFAULT_SECURITY_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  ctx.res.write("retry: 3000\n: connected\n\n");
  const heartbeat = setInterval(() => ctx.res.write(": heartbeat\n\n"), ctx.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  try {
    await pumpEvents({
      handlers: ctx.handlers,
      caller: ctx.caller,
      since: streamSince(ctx),
      write: (event) => ctx.res.write(formatSseFrame(event)),
      onClose: (listener) => {
        ctx.res.once("close", listener);
      },
    });
  } finally {
    clearInterval(heartbeat);
    release();
    ctx.res.end();
  }
};

export const eventRoutes = {
  "GET /v1/stream": stream,
  "POST /v1/webhooks": jsonBodyRoute(201, RegisterWebhookRequest, (req, ctx) =>
    ctx.handlers.registerWebhook(req, ctx.caller),
  ),
  "DELETE /v1/webhooks/:id": deleteWebhook,
} satisfies AuthedRouteHandlers;
