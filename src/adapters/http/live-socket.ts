import type { Server } from "node:http";
import type { Duplex } from "node:stream";
import { type Caller, type DeskApiHandlers, httpStatusForError } from "../../domain/api.ts";
import { BadRequestError, InternalError, NotFoundError, toApiErrorEnvelope } from "../../ports/errors.ts";
import { isDeskError } from "../mcp/tools.ts";
import { boardScope } from "./board-scope.ts";
import { authenticateCaller, authorizeCaller, rejectCrossOriginStream, rejectForeignClient } from "./caller-auth.ts";
import { DEFAULT_HEARTBEAT_MS, formatWsFrame, pumpEvents, streamSince } from "./live-events.ts";
import type { RequestCtx } from "./request-context.ts";
import { headerValue } from "./request-params.ts";
import { errorResponseHeaders } from "./responses.ts";
import { CLOSE_FRAME, PING_FRAME, handshakeResponse, hasCloseFrame, isWebSocketUpgrade, rejectResponse } from "./ws.ts";

const LIVE_SOCKET_PATH = "/v1/ws";

/** Everything an upgrade needs: the raw socket replaces `ServerResponse`. */
interface UpgradeCtx extends Pick<RequestCtx, "req" | "url" | "opts" | "gate" | "agents"> {
  readonly socket: Duplex;
}

/** Same JSON events as `/v1/stream`, one text frame each, with ping frames as the heartbeat. */
const pumpSocket = async (ctx: UpgradeCtx, handlers: DeskApiHandlers, caller: Caller): Promise<void> => {
  const { socket } = ctx;
  socket.on("data", (chunk: Buffer) => {
    if (hasCloseFrame(chunk)) socket.end(CLOSE_FRAME);
  });
  const heartbeat = setInterval(() => socket.write(PING_FRAME), ctx.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  try {
    await pumpEvents({
      handlers,
      caller,
      since: streamSince(ctx),
      write: (event) => socket.write(formatWsFrame(event)),
      onClose: (listener) => {
        socket.once("close", listener);
      },
    });
  } finally {
    clearInterval(heartbeat);
    socket.end();
  }
};

/** `GET /v1/ws` upgrade: the `/v1/stream` auth, board scope, and hold-slot rules over RFC 6455 frames. */
export const openLiveSocket = async (ctx: UpgradeCtx): Promise<void> => {
  rejectForeignClient(ctx);
  if (ctx.url.pathname !== LIVE_SOCKET_PATH || !isWebSocketUpgrade(ctx.req))
    throw new NotFoundError({ message: `route not found: upgrade ${ctx.url.pathname}` });
  const key = headerValue(ctx.req, "sec-websocket-key");
  if (key === null) throw new BadRequestError({ message: "missing Sec-WebSocket-Key", issues: [] });
  rejectCrossOriginStream(ctx.req, ctx.opts.allowedOrigins, "cross-origin WebSocket upgrades are not accepted");
  const caller = await authenticateCaller(ctx, "GET", LIVE_SOCKET_PATH);
  if (caller.kind === "agent") ctx.agents.add(caller.instance, ctx.socket);
  authorizeCaller("read", caller);
  const { handlers } = await boardScope(ctx);
  if (ctx.socket.destroyed) return;
  const release = ctx.gate.acquire();
  ctx.socket.write(handshakeResponse(key));
  try {
    await pumpSocket(ctx, handlers, caller);
  } finally {
    release();
  }
};

export const rejectSocket = (socket: Duplex, err: unknown): void => {
  const deskError = isDeskError(err) ? err : new InternalError({ message: "unhandled upgrade error", cause: err });
  const envelope = toApiErrorEnvelope(deskError);
  const status = httpStatusForError(envelope.error.code);
  socket.end(rejectResponse(status, JSON.stringify(envelope), errorResponseHeaders(deskError)));
};

/**
 * Upgraded sockets leave the HTTP server's connection list, so `closeAllConnections()` (what shutdown calls before
 * `close()`) is extended to end live WebSockets too; a socket error just drops its socket.
 */
export const trackLiveSockets = (server: Server): ((socket: Duplex) => void) => {
  const live = new Set<Duplex>();
  const closeHttp = server.closeAllConnections.bind(server);
  server.closeAllConnections = () => {
    closeHttp();
    for (const socket of live) socket.destroy();
  };
  return (socket) => {
    live.add(socket);
    socket.once("close", () => live.delete(socket));
    socket.on("error", () => socket.destroy());
  };
};
