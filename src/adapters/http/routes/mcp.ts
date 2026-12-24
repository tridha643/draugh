import { ForbiddenError } from "../../../ports/errors.ts";
import { enrollmentRpc } from "../../mcp/enrollment.ts";
import { handleMcpLineJson } from "../../mcp/server.ts";
import { withMcpBoard } from "../../mcp/board-calls.ts";
import { rejectCrossSite } from "../caller-auth.ts";
import { readBodyText, readJsonRecord } from "../request-body.ts";
import type { AuthedCtx, RequestCtx } from "../request-context.ts";
import { DEFAULT_SECURITY_HEADERS, NO_STORE_HEADERS, sendJson, sendJsonRaw } from "../responses.ts";
import type { AuthedRouteHandlers, OpenRouteHandlers } from "../route-handlers.ts";
import { collectAgentGrant } from "./auth.ts";

const MCP_NO_STREAM_BUF = Buffer.from(
  JSON.stringify({ error: { code: "bad_request", message: "Draugh MCP is stateless; use POST /mcp" } }),
  "utf8",
);

const mcpEnrollment = async (ctx: RequestCtx): Promise<void> => {
  const abandoned = new AbortController();
  ctx.res.once("close", () => abandoned.abort());
  rejectCrossSite(ctx.req, ctx.opts.allowedOrigins);
  const reply = await enrollmentRpc(await readJsonRecord(ctx.req), {
    enroll: ctx.opts.auth.enroll,
    pollEnrollment: async (id, wait = 0) => {
      const release = wait > 0 ? ctx.gate.acquire() : () => undefined;
      try {
        return await collectAgentGrant(ctx, id, wait, abandoned.signal);
      } finally {
        release();
      }
    },
  });
  if (reply !== null) return sendJson(ctx.res, 200, reply, NO_STORE_HEADERS);
  ctx.res.writeHead(202, DEFAULT_SECURITY_HEADERS);
  ctx.res.end();
};

export const answerMcpRequest = async (
  ctx: Pick<AuthedCtx, "req" | "res" | "opts" | "gate" | "boardId" | "caller">,
): Promise<void> => {
  const abandoned = new AbortController();
  ctx.res.once("close", () => abandoned.abort());
  if (ctx.caller.apiOnly) throw new ForbiddenError({ message: "This token is for the HTTP API only" });
  if (ctx.opts.exeDev && ctx.caller.kind === "human")
    throw new ForbiddenError({ message: "An exe.dev sign-in acts as you. Connect agents with a Draugh token." });
  let status = 200;
  const handle = (line: string) =>
    handleMcpLineJson(line, ctx.opts.workspace, ctx.caller, {
      acquireHold: ctx.gate.acquire,
      signal: abandoned.signal,
      headers: ctx.req.headers,
      onRefused: (refused) => {
        status = refused;
      },
    });
  const run = withMcpBoard(handle, ctx.boardId);
  const response = await run(await readBodyText(ctx.req));
  if (response !== null) return sendJsonRaw(ctx.res, status, response);
  ctx.res.writeHead(202, DEFAULT_SECURITY_HEADERS);
  ctx.res.end();
};

export const refuseMcpStream = async ({ res }: Pick<RequestCtx, "res">): Promise<void> =>
  sendJsonRaw(res, 405, MCP_NO_STREAM_BUF, { Allow: "POST" });

export const openMcpRoutes = {
  "GET /mcp": refuseMcpStream,
  "POST /mcp/enroll": mcpEnrollment,
} satisfies OpenRouteHandlers;

export const mcpRoutes = {
  "POST /mcp": answerMcpRequest,
} satisfies AuthedRouteHandlers;
