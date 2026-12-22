import { Schema } from "effect";
import type { ServerResponse } from "node:http";
import { ApproveRequest, IssueGrantRequest, RevokeRequest } from "../../../domain/api.ts";
import { mimeEssence } from "../../../domain/limits.ts";
import type { AuthHandlers } from "../../../ports/auth.ts";
import { ForbiddenError, NotFoundError } from "../../../ports/errors.ts";
import { callerIdentity } from "../../auth/grant.ts";
import { reviewOAuth } from "../../auth/oauth.ts";
import { readJsonRecord } from "../request-body.ts";
import type { AuthedCtx, BaseCtx } from "../request-context.ts";
import { headerValue } from "../request-params.ts";
import { JSON_CONTENT_TYPE, NO_STORE_HEADERS, sendJson, sendResponseBody } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";
import { viaServe } from "../serve-socket.ts";

/** Collecting an approval replaces the identity's previous token, so its open connections end here. */
export const collectAgentGrant = async (ctx: BaseCtx, ...args: Parameters<AuthHandlers["pollEnrollment"]>) => {
  const reply = await ctx.opts.auth.pollEnrollment(...args);
  if (reply.status === "approved") ctx.agents.close(reply.instance);
  return reply;
};

const loginProvider = ({ req, opts, caller }: AuthedCtx): string => {
  if (caller.kind === "agent") return "token";
  if (viaServe(req.socket)) return "tailscale";
  if (opts.exeDev) return "exe.dev";
  return caller.instance === "local@loopback" ? "local" : "tailscale";
};

const grants = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, { grants: await ctx.opts.auth.listGrants(ctx.caller) }, NO_STORE_HEADERS);

/** A revoke that can't be saved still stops the token, so the agent is cut off either way. */
const revokeAgent = (req: typeof RevokeRequest.Type, { opts, agents, caller }: AuthedCtx) =>
  opts.auth.revoke(req, caller).finally(() => {
    agents.close(req.instance);
    return opts.workspace.dropWebhooks(req.instance);
  });

export const sendOAuthReply = async (res: ServerResponse, reply: Response) => {
  sendResponseBody(res, reply.status, JSON_CONTENT_TYPE, await reply.text(), {
    ...NO_STORE_HEADERS,
    ...Object.fromEntries(reply.headers),
    "Referrer-Policy": "no-referrer",
  });
};

export const authRoutes = {
  "GET /auth/me": async (ctx) =>
    sendJson(
      ctx.res,
      200,
      {
        ...callerIdentity(ctx.caller),
        provider: loginProvider(ctx),
        mcpUrl: ctx.caller.kind === "human" ? ctx.opts.mcpUrl : undefined,
        ...(ctx.opts.oauth && ctx.caller.kind === "human" && { oauth: true }),
      },
      NO_STORE_HEADERS,
    ),
  "GET /auth/pending": async (ctx) =>
    sendJson(ctx.res, 200, { pending: await ctx.opts.auth.pending() }, NO_STORE_HEADERS),
  "POST /auth/deny": jsonBodyRoute(
    200,
    Schema.Struct({ userCode: Schema.String }),
    async (req, ctx) => ({ denied: await ctx.opts.auth.deny(req.userCode) }),
    NO_STORE_HEADERS,
  ),
  "POST /auth/oauth": async (ctx) => {
    if (!ctx.opts.oauth) throw new NotFoundError({ message: "OAuth disabled" });
    if (mimeEssence(headerValue(ctx.req, "content-type") ?? "") !== "application/json")
      throw new ForbiddenError({ message: "Expected JSON" });
    const response = await reviewOAuth(ctx.opts.oauth, ctx.opts.auth, ctx.caller, await readJsonRecord(ctx.req));
    await sendOAuthReply(ctx.res, response);
  },
  "POST /auth/approve": jsonBodyRoute(
    200,
    ApproveRequest,
    (req, ctx) => ctx.opts.auth.approve(req, ctx.caller),
    NO_STORE_HEADERS,
  ),
  "POST /auth/revoke": jsonBodyRoute(200, RevokeRequest, revokeAgent, NO_STORE_HEADERS),
  "POST /auth/grants": jsonBodyRoute(
    201,
    IssueGrantRequest,
    async (req, ctx) => {
      if (req.remoteMcp && !ctx.opts.mcpUrl) throw new ForbiddenError({ message: "Remote MCP is disabled" });
      const issued = await ctx.opts.auth.issue(req, ctx.caller.instance);
      ctx.agents.close(issued.instance);
      return issued;
    },
    NO_STORE_HEADERS,
  ),
  "GET /auth/grants": grants,
} satisfies AuthedRouteHandlers;
