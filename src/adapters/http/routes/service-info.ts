import type { IncomingMessage } from "node:http";
import {
  AGENT_SETUP_MARKDOWN,
  DEFAULT_DRAUGH_ORIGIN,
  LLMS_TXT_CONTENT,
  openApiDocument,
  withOrigin,
} from "../../../domain/api.ts";
import { requestScheme, validatedHost } from "../access.ts";
import type { RequestCtx } from "../request-context.ts";
import { MARKDOWN_CONTENT_TYPE, sendJson, sendJsonRaw, sendResponseBody } from "../responses.ts";
import type { AuthedRouteHandlers, OpenRouteHandlers } from "../route-handlers.ts";
import { kitSummaries } from "../../card-render/surface-kit.ts";

const OPENAPI_JSON_BUF = Buffer.from(JSON.stringify(openApiDocument()), "utf8");

const KITS_JSON_BUF = Buffer.from(JSON.stringify(kitSummaries()), "utf8");

const health = async ({ res, handlers, gate }: RequestCtx): Promise<void> =>
  sendJson(res, 200, { ...(await handlers.health()), heldConnections: gate.count() });

/**
 * Origin the client reached Draugh at: validated `Host`, plus `X-Forwarded-Proto` / `X-Forwarded-Host` only when
 * `trustProxy` is explicitly enabled. Rejects malformed hosts so crafted headers cannot inject paths or markup.
 */
const requestOrigin = (req: IncomingMessage, trustProxy = false): string => {
  const forwarded = trustProxy ? validatedHost(req.headers["x-forwarded-host"]) : null;
  const host = forwarded ?? validatedHost(req.headers.host);
  return host === null ? DEFAULT_DRAUGH_ORIGIN : `${requestScheme(req, trustProxy)}://${host}`;
};

/** Agent docs are written against `DEFAULT_DRAUGH_ORIGIN`; serve them with the origin this request used. */
const agentDoc =
  (contentType: string, text: string) =>
  async ({ req, res, opts }: RequestCtx): Promise<void> =>
    sendResponseBody(res, 200, contentType, withOrigin(text, requestOrigin(req, opts.trustProxy)));

const guide = async ({ req, res, handlers, opts }: RequestCtx): Promise<void> => {
  const { markdown } = await handlers.designGuide();
  sendResponseBody(res, 200, MARKDOWN_CONTENT_TYPE, withOrigin(markdown, requestOrigin(req, opts.trustProxy)));
};

export const openServiceInfoRoutes = {
  "GET /health": health,
  "GET /llms.txt": agentDoc("text/plain; charset=utf-8", LLMS_TXT_CONTENT),
  "GET /setup": agentDoc(MARKDOWN_CONTENT_TYPE, AGENT_SETUP_MARKDOWN),
  "GET /guide": guide,
} satisfies OpenRouteHandlers;

export const serviceInfoRoutes = {
  "GET /v1/openapi.json": async ({ res }) => sendJsonRaw(res, 200, OPENAPI_JSON_BUF),
  "GET /v1/kits": async ({ res }) => sendJsonRaw(res, 200, KITS_JSON_BUF),
} satisfies AuthedRouteHandlers;
