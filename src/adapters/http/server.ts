import { type IncomingMessage, type Server, createServer } from "node:http";
import { resolve } from "node:path";
import type { Duplex } from "node:stream";
import { normalizeBasePath } from "../../domain/env.ts";
import { MAX_HOLD_CONNECTIONS } from "../../domain/limits.ts";
import { DEFAULT_BOARD_ID } from "../../domain/workspace.ts";
import { boardScope } from "./board-scope.ts";
import { authenticateCaller, authorizeCaller, keyBootstrap, rejectForeignClient } from "./caller-auth.ts";
import { createAgentConnections, createHoldGate } from "./held-connections.ts";
import { type LruLimits, createLruCache } from "./http-cache.ts";
import { openLiveSocket, rejectSocket, trackLiveSockets } from "./live-socket.ts";
import { answerRemoteAgent } from "./remote-agent.ts";
import type { BaseCtx, DeskHttpServerOptions, RequestCtx } from "./request-context.ts";
import { routedUrl } from "./request-url.ts";
import { sendErrorResponse } from "./responses.ts";
import { EMPTY_ROUTE_PARAMS, matchRoute } from "./route-table.ts";
import type { ServerCaches } from "./server-caches.ts";
import { createIndexRewriter, serveStaticFile } from "./static-files.ts";

export interface DeskHttpServer {
  readonly server: Server;
  readonly remoteMcp: Server | undefined;
  /** Open SSE streams plus enrollment long-polls, capped at `MAX_HOLD_CONNECTIONS`. */
  readonly getHeldConnections: () => number;
}

/** Write and read-only variants of up to 32 boards, capped at 32 MiB of JSON. */
const BOARD_CACHE_LIMITS: LruLimits = { maxEntries: 64, maxBytes: 32 * 1024 * 1024 };

/** Up to 64 `(boardId, head, limit)` history JSON bodies, capped at 4 MiB. */
const HISTORY_CACHE_LIMITS: LruLimits = { maxEntries: 64, maxBytes: 4 * 1024 * 1024 };

/** Up to 256 `(boardId, cardId, head, limit)` card history JSON bodies, capped at 4 MiB. */
const CARD_HISTORY_CACHE_LIMITS: LruLimits = { maxEntries: 256, maxBytes: 4 * 1024 * 1024 };

const dispatch = async (base: BaseCtx): Promise<void> => {
  rejectForeignClient(base);
  const method = (base.req.method ?? "GET").toUpperCase();
  if (await keyBootstrap(base, method)) return;
  const found = matchRoute(method, base.url.pathname);
  const main = { handlers: base.opts.workspace.main, boardId: DEFAULT_BOARD_ID };
  if (found === null) return serveStaticFile({ ...base, ...main, params: EMPTY_ROUTE_PARAMS }, method);
  const ctx: RequestCtx = { ...base, ...main, params: found.params };
  const { route } = found;
  if (route.auth === "tailnet") return route.run(ctx);
  const caller = await authenticateCaller(ctx, method, route.template);
  if (caller.kind === "agent") ctx.agents.add(caller.instance, ctx.res);
  authorizeCaller(route.auth, caller);
  return route.run({ ...ctx, ...(await boardScope(ctx)), caller });
};

/**
 * Pure `node:http` Draugh API: `/health`, `/llms.txt`, `/setup`, `/guide`, `/mcp`, `/auth/*`, `/v1/*`, `/a/:id`,
 * `/p/:id`, the `/v1/ws` WebSocket upgrade, and the web UI.
 */
export const createDeskHttpServer = (opts: DeskHttpServerOptions): DeskHttpServer => {
  const gate = createHoldGate(MAX_HOLD_CONNECTIONS);
  const agents = createAgentConnections();
  const basePath = normalizeBasePath(opts.basePath);
  const caches: ServerCaches = {
    boards: createLruCache(BOARD_CACHE_LIMITS, (entry) => entry.body.byteLength),
    boardHistory: createLruCache(HISTORY_CACHE_LIMITS, (body) => body.byteLength),
    cardHistory: createLruCache(CARD_HISTORY_CACHE_LIMITS, (body) => body.byteLength),
    staticFiles: new Map(),
    webDistRoot: opts.webDistDir === undefined ? null : resolve(opts.webDistDir),
    basePath,
    rewriteIndex: createIndexRewriter(basePath, opts.sandbox !== undefined, Boolean(opts.proxyLogin)),
  };
  const server = createServer(async (req, res) => {
    const url = routedUrl(req, basePath);
    if (opts.sandbox !== undefined && url.pathname.startsWith("/s/")) {
      opts.sandbox.emit("request", req, res);
      return;
    }
    const noStore = url.pathname.startsWith("/auth/") || url.pathname === "/mcp/enroll";
    try {
      await dispatch({ req, res, url, opts, gate, agents, caches });
    } catch (err) {
      sendErrorResponse(res, err, noStore);
    } finally {
      if (!res.writableEnded) res.destroy();
    }
  });
  const track = trackLiveSockets(server);
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    track(socket);
    openLiveSocket({ req, socket, url: routedUrl(req, basePath), opts, gate, agents }).catch((err: unknown) =>
      rejectSocket(socket, err),
    );
  });
  const endpoint = opts.mcpUrl
    ? createServer(async (req, res) => {
        try {
          res.setHeader("Cache-Control", "no-store");
          await answerRemoteAgent({ req, res, opts, gate, agents, caches, url: routedUrl(req, "/agent") });
        } catch (err) {
          sendErrorResponse(res, err, true, req.url === "/mcp" ? opts.oauth?.resource : undefined);
        } finally {
          if (!res.writableEnded) res.destroy();
        }
      })
    : undefined;
  return { server, remoteMcp: endpoint, getHeldConnections: gate.count };
};
