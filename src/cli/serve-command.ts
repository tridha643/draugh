import type { Server } from "node:http";
import { join } from "node:path";
import { setInterval } from "node:timers/promises";
import { Predicate } from "effect";
import { createRenderTokenCodec } from "../adapters/http/render-token.ts";
import type { SandboxCard } from "../adapters/card-render/card-html.ts";
import { createSandboxServer } from "../adapters/http/sandbox.ts";
import { listenForServe, listenPrivate } from "../adapters/http/serve-socket.ts";
import { createDeskHttpServer } from "../adapters/http/server.ts";
import { makeAuthHandlers } from "../control/handlers.ts";
import type { DeskApiHandlers } from "../domain/api.ts";
import { parseCardId, type CardId } from "../domain/board-ids.ts";
import { renderInstance } from "../domain/card-instance.ts";
import { parseInstance } from "../domain/card-props.ts";
import type { DeskEnv } from "../domain/env.ts";
import { BoardId, type WorkspaceHandlers } from "../domain/workspace.ts";
import { localCaller, type CliIo, envValue, type RuntimeCtx, originOf } from "./cli-context.ts";

const SANDBOX_CALLER = localCaller("sandbox@desk", "agent", ["read"]);

const listen = async (server: Server, port: number | string, host: string): Promise<void> => {
  if (Predicate.isString(port)) {
    await listenPrivate(server, port);
    return;
  }
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => done());
  });
};

const close = (server: Server | undefined): Promise<void> =>
  new Promise((done) => {
    if (!server) return done();
    server.closeAllConnections();
    server.close(() => done());
  });

const contentAtRev = async (
  handlers: DeskApiHandlers,
  card: { readonly id: CardId; readonly rev: number; readonly baseVersion: string; readonly content: string },
  rev: string | null,
): Promise<{ readonly content: string; readonly version: string } | null> => {
  if (rev === null || rev === String(card.rev)) return { content: card.content, version: card.baseVersion };
  const content = await handlers.cardContentAt(card.id, rev);
  return content === null ? null : { content, version: rev };
};

const deliverReviews = async (workspace: WorkspaceHandlers, io: CliIo, signal: AbortSignal): Promise<void> => {
  const ticks = setInterval(io.reviewDeliveryMs, undefined, { signal });
  while (await ticks.next().then(Boolean, () => false)) {
    await workspace.deliverReviews().catch((err: unknown) => io.error(`Could not deliver reviews: ${String(err)}`));
  }
};

const boardHandlers = (workspace: WorkspaceHandlers, board: BoardId): Promise<DeskApiHandlers | null> =>
  workspace.board(board).catch(() => null);

const loadSandboxCard = async (
  workspace: WorkspaceHandlers,
  id: CardId,
  rev: string | null,
  board: BoardId,
): Promise<SandboxCard | null> => {
  const handlers = await boardHandlers(workspace, board);
  if (handlers === null) return null;
  const card = await handlers.getCard(id, { raw: true }, SANDBOX_CALLER);
  if (card === null) return null;
  const loaded = await contentAtRev(handlers, card, rev);
  if (loaded === null) return null;
  const ref = card.kind === "html" ? parseInstance(loaded.content) : null;
  if (ref !== null) {
    const mainId = parseCardId(ref.source);
    const main = mainId && (await handlers.getCard(mainId, { raw: true }, SANDBOX_CALLER));
    // why: no version, so the render cache hashes the content and a new main revision is never a stale hit.
    return { id, kind: card.kind, title: card.title, content: renderInstance(ref, main), kits: main?.kits };
  }
  return { id: card.id, kind: card.kind, title: card.title, ...loaded, kits: card.kits, meta: card.meta };
};

const remoteOAuth = (env: DeskEnv, io: CliIo) => {
  const secret = envValue(io, "DESK_OAUTH_SECRET");
  if (!secret) return undefined;
  if (!env.remoteMcp || !env.approvalOrigin || secret.length < 32)
    throw new Error(
      "MCP OAuth needs DESK_APPROVE_URL, a remote listener and a strong DESK_OAUTH_SECRET (32+ characters)",
    );
  return { resource: env.remoteMcp.url, approvalBase: env.approvalOrigin + env.basePath, secret };
};

export const serveBoards = async ({ env, io, runtime, workspace, held }: RuntimeCtx): Promise<number> => {
  const urls = { api: originOf(env.host, env.port), sandbox: originOf(env.host, env.sandboxPort) };
  const exeDev = env.exeDevEmails.size > 0;
  const renderTokens = createRenderTokenCodec();
  const sandbox = createSandboxServer({
    loadCard: (id, rev, board) => loadSandboxCard(workspace, id, rev, board),
    mainOrigin: urls.api,
    assetOrigin: exeDev ? "" : urls.api,
    tailnetOnly: env.tailnetOnly,
    allowedParentOrigins: env.allowedOrigins,
    trustProxy: env.trustProxy,
    publicRead: env.publicRead,
    verifyRenderToken: renderTokens.verify,
  });
  const desk = createDeskHttpServer({
    workspace,
    renderPdf: async (cards, palette) => {
      const { renderCardPdf } = await import("../adapters/chromium/card-pdf.ts");
      return renderCardPdf(cards, palette, join(env.boardDir, "assets"));
    },
    relayDir: envValue(io, "DRAUGH_RELAY_DIR"),
    auth: await runtime.runPromise(makeAuthHandlers),
    mcpUrl: env.remoteMcp?.url,
    oauth: remoteOAuth(env, io),
    webDistDir: env.webDistDir,
    tailnetOnly: env.tailnetOnly,
    sandboxOrigin: urls.sandbox,
    publicRead: env.publicRead,
    basePath: env.basePath,
    trustProxy: env.trustProxy,
    ...(exeDev ? { exeDev: true, sandbox } : {}),
    proxyLogin: (exeDev || env.tailscaleServe || env.tailscaleLogins.size > 0) && env.publicRead === "off",
    allowedOrigins: env.allowedOrigins,
    signRenderToken: renderTokens.sign,
    renderTokenTtlMs: renderTokens.ttlMs,
  });
  held.count = desk.getHeldConnections;
  const stopped = new AbortController();
  let delivery = Promise.resolve();
  const serveSocket = await listenForServe(desk.server, env.tailscaleSocket);
  try {
    await listen(desk.server, env.port, env.host);
    await listen(sandbox, env.sandboxPort, env.host);
    if (desk.remoteMcp && env.remoteMcp) await listen(desk.remoteMcp, env.remoteMcp.listen, "127.0.0.1");
    delivery = deliverReviews(workspace, io, stopped.signal);
    await io.untilShutdown(urls);
  } finally {
    stopped.abort();
    await delivery;
    serveSocket?.close();
    await Promise.all([close(desk.server), close(sandbox), close(desk.remoteMcp)]);
  }
  return 0;
};
