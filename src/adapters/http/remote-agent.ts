import { mimeEssence } from "../../domain/limits.ts";
import { DEFAULT_BOARD_ID } from "../../domain/workspace.ts";
import { ForbiddenError, NotFoundError } from "../../ports/errors.ts";
import { REMOTE_SCOPES } from "../auth/grant.ts";
import { oauthPaths, publicOAuth } from "../auth/oauth.ts";
import { boardScope } from "./board-scope.ts";
import { authorizeCaller, bearerCaller, bearerToken } from "./caller-auth.ts";
import { readBodyBytes } from "./request-body.ts";
import type { BaseCtx, CallerCtx } from "./request-context.ts";
import { headerValue } from "./request-params.ts";
import { MARKDOWN_CONTENT_TYPE, NO_STORE_HEADERS, sendJson, sendResponseBody } from "./responses.ts";
import { matchRoute } from "./route-table.ts";
import { collectAgentGrant, sendOAuthReply } from "./routes/auth.ts";
import { answerMcpRequest, refuseMcpStream } from "./routes/mcp.ts";

const remoteCaller = async (ctx: CallerCtx, token: string) => {
  const caller = await bearerCaller(ctx, token, ctx.req.url === "/mcp");
  if (caller.kind !== "agent" || !caller.remoteMcp)
    throw new ForbiddenError({ message: "This grant does not allow remote access" });
  authorizeCaller("read", caller);
  if ([...caller.scopes].some((s) => !REMOTE_SCOPES.has(s)))
    throw new ForbiddenError({ message: "Only read, write and edit scopes are accepted here" });
  return caller;
};

const REMOTE_API_ROUTES = new Set([
  "GET /auth/me",
  "GET /v1/board",
  "GET /v1/workspace",
  "GET /v1/marks",
  "GET /v1/cards/:id",
  "PUT /v1/cards/:id",
  "POST /v1/marks/:id/reply",
]);

const remoteApi = async (ctx: BaseCtx, token: string): Promise<void> => {
  const query = ctx.url.searchParams();
  if (query.has("key") || query.has("png")) throw new NotFoundError({ message: "route not found" });
  const method = ctx.req.method ?? "GET";
  if (`${method} ${ctx.url.pathname}` === "GET /guide") {
    const caller = await remoteCaller(ctx, token);
    const origin = new URL("/agent", ctx.opts.mcpUrl).href;
    const { markdown } = await ctx.opts.workspace.main.designGuide(caller, origin);
    return sendResponseBody(ctx.res, 200, MARKDOWN_CONTENT_TYPE, markdown, NO_STORE_HEADERS);
  }
  const found = matchRoute(method, ctx.url.pathname);
  if (!found || found.route.auth === "tailnet" || !REMOTE_API_ROUTES.has(method + " " + found.route.template))
    throw new NotFoundError({ message: "route not found" });
  const caller = await remoteCaller(ctx, token);
  ctx.agents.add(caller.instance, ctx.res);
  authorizeCaller(found.route.auth, caller);
  const scope = await boardScope(ctx);
  if (found.route.template === "/v1/board")
    return sendJson(ctx.res, 200, await scope.handlers.snapshot({}, caller), NO_STORE_HEADERS);
  return found.route.run({ ...ctx, ...scope, caller, params: found.params });
};

const oauthEndpoint = async (ctx: BaseCtx) => {
  const config = ctx.opts.oauth;
  if (!config) return false;
  const { req, res } = ctx;
  const url = new URL(req.url ?? "/", config.resource);
  if (!oauthPaths.has(url.pathname) || url.origin !== new URL(config.resource).origin) return false;
  const body = req.method === "POST" ? (await readBodyBytes(req, 16384)).toString("utf8") : "";
  const reply = await publicOAuth(
    config,
    { pollEnrollment: (id) => collectAgentGrant(ctx, id) },
    req.method ?? "GET",
    url,
    mimeEssence(headerValue(req, "content-type") ?? ""),
    body,
  );
  await sendOAuthReply(res, reply);
  return true;
};

export const answerRemoteAgent = async (ctx: BaseCtx): Promise<void> => {
  const { req, res } = ctx;
  const origin = headerValue(req, "origin");
  if (origin !== null && origin + "/mcp" !== ctx.opts.mcpUrl)
    throw new ForbiddenError({ message: "Unexpected agent origin" });
  if (await oauthEndpoint(ctx)) return;
  const token = bearerToken(req) ?? "";
  if (req.url?.startsWith("/agent/")) return remoteApi(ctx, token);
  if (req.url !== "/mcp") throw new NotFoundError({ message: "route not found" });
  if (req.method !== "POST") return refuseMcpStream(ctx);
  const caller = await remoteCaller(ctx, token);
  ctx.agents.add(caller.instance, res);
  return answerMcpRequest({ ...ctx, caller, boardId: DEFAULT_BOARD_ID });
};
