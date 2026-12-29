import type { IncomingMessage } from "node:http";
import {
  AGENT_SETUP_MARKDOWN,
  BrowserLogEntry,
  DEFAULT_DRAUGH_ORIGIN,
  LLMS_TXT_CONTENT,
  openApiDocument,
  withOrigin,
} from "../../../domain/api.ts";
import { bearerCaller, bearerToken } from "../caller-auth.ts";
import { requestScheme, validatedHost } from "../access.ts";
import { writeBrowserLog } from "../browser-log.ts";
import type { RequestCtx } from "../request-context.ts";
import { MARKDOWN_CONTENT_TYPE, NO_STORE_HEADERS, sendJson, sendJsonRaw, sendResponseBody } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute, type OpenRouteHandlers } from "../route-handlers.ts";
import { kitSummaries } from "../../card-render/kit-assets.ts";

const OPENAPI_JSON_BUF = Buffer.from(JSON.stringify(openApiDocument()), "utf8");

const KITS_JSON_BUF = Buffer.from(JSON.stringify(kitSummaries()), "utf8");

const health = async ({ res, handlers, gate }: RequestCtx): Promise<void> =>
  sendJson(res, 200, { ...(await handlers.health()), heldConnections: gate.count() });

const requestOrigin = (req: IncomingMessage, trustProxy = false): string => {
  const forwarded = trustProxy ? validatedHost(req.headers["x-forwarded-host"]) : null;
  const host = forwarded ?? validatedHost(req.headers.host);
  return host === null ? DEFAULT_DRAUGH_ORIGIN : `${requestScheme(req, trustProxy)}://${host}`;
};

const agentDoc =
  (contentType: string, text: string) =>
  async ({ req, res, opts }: RequestCtx): Promise<void> =>
    sendResponseBody(res, 200, contentType, withOrigin(text, requestOrigin(req, opts.trustProxy)));

const guide = async ({ req, res, handlers, opts }: RequestCtx): Promise<void> => {
  const token = bearerToken(req);
  const caller = token === null ? undefined : await bearerCaller({ req, opts }, token);
  const { markdown } = await handlers.designGuide(caller, requestOrigin(req, opts.trustProxy));
  sendResponseBody(res, 200, MARKDOWN_CONTENT_TYPE, markdown, NO_STORE_HEADERS);
};

export const openServiceInfoRoutes = {
  "GET /health": health,
  "GET /llms.txt": agentDoc("text/plain; charset=utf-8", LLMS_TXT_CONTENT),
  "GET /setup": agentDoc(MARKDOWN_CONTENT_TYPE, AGENT_SETUP_MARKDOWN),
  "GET /guide": guide,
} satisfies OpenRouteHandlers;

export const serviceInfoRoutes = {
  "POST /v1/browser-log": jsonBodyRoute(202, BrowserLogEntry, async (entry, { req, caller }) => {
    writeBrowserLog(entry, caller.instance, req.headers["user-agent"]);
    return { logged: true };
  }),
  "GET /v1/openapi.json": async ({ res }) => sendJsonRaw(res, 200, OPENAPI_JSON_BUF),
  "GET /v1/kits": async ({ res }) => sendJsonRaw(res, 200, KITS_JSON_BUF),
} satisfies AuthedRouteHandlers;
