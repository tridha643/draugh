import { REMOTE_SCOPES, callerIdentity, hasScope } from "../../src/adapters/auth/grant.ts";
// Runtime-neutral HTTP request router for the Cloudflare Durable Object workspace.

import { oauthChallenge, oauthPaths, publicOAuth, reviewOAuth } from "../../src/adapters/auth/oauth.ts";
import { enrollmentRpc } from "../../src/adapters/mcp/enrollment.ts";
import { isPublicReadable } from "../../src/adapters/http/access.ts";
import { decodeBrowserLog, writeBrowserLog } from "../../src/adapters/http/browser-log.ts";
import { sandboxCsp } from "../../src/adapters/http/sandbox-csp.ts";
import { workerEnvelope, workerUploadType } from "../../src/adapters/cloudflare/limits.ts";
import { extractRequestToken } from "./worker-core.mjs";
import { timingSafeEqual } from "node:crypto";
import { DEFAULT_BOARD_ID, StorageError, requireHuman } from "./board-storage.mjs";
import { CF_DESIGN_GUIDE, handleMcpPayload } from "./mcp.mjs";
import { createRenderTokenCodec, renderCardPermalink, renderSandboxHtml } from "./sandbox.mjs";

const ALL_SCOPES = new Set([...REMOTE_SCOPES, "admin", "webhooks"]);
const PUBLIC_READER = { kind: "agent", instance: "public@viewer", scopes: new Set(["read"]) };
const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };

const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...extra } });

const text = (status, body, contentType = "text/plain; charset=utf-8", extra = {}) =>
  new Response(body, { status, headers: { "content-type": contentType, ...extra } });

function privateResponse(response) {
  for (const [key, value] of Object.entries(NO_STORE)) response.headers.set(key, value);
  return response;
}

function errorResponse(error) {
  if (error instanceof StorageError) {
    return json(error.status, { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }, NO_STORE);
  }
  return json(500, { error: { code: "internal", message: error instanceof Error ? error.message : String(error) } }, NO_STORE);
}

function safeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function requireScope(caller, scope) {
  if (!hasScope(caller.scopes, scope)) throw new StorageError(403, "forbidden", `missing required scope: ${scope}`);
}

/** For routes anyone can call and for logged bodies: stop reading before a large one costs memory. */
async function readPublicText(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > 16384) throw new StorageError(413, "bad_request", "Request too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const readJson = async (request) => parseJson(await request.text());

function parseJson(raw) {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new StorageError(400, "bad_request", "invalid JSON request body");
  }
}

function cardToMarkdown(card, origin, boardId) {
  const qs = boardId === DEFAULT_BOARD_ID ? "" : `?board=${encodeURIComponent(boardId)}`;
  if (card.kind === "md") return card.content;
  if (card.kind === "html") return `# ${card.title}\n\nLive card: ${origin}/s/${encodeURIComponent(card.id)}${qs}\n`;
  const fence = card.kind === "diff" ? "diff" : card.kind === "json" ? "json" : "";
  return `# ${card.title}\n\n\`\`\`${fence}\n${card.content}\n\`\`\`\n`;
}

/** The main server's rules for anonymous reads. It serves Card pages on their own, in both public modes. */
function isPublicRead(mode, { method, headers }, pathname) {
  const verb = method === "HEAD" ? "GET" : method;
  const [, prefix] = /^(\/v1\/cards|\/a|\/p|\/s)\/[^/]+$/.exec(pathname) ?? [];
  const template = prefix ? `${prefix}/:id` : pathname;
  if (template === "/s/:id") return mode !== "off" && verb === "GET";
  // A refused bearer token answers 401. A stale cookie reads as an anonymous visitor.
  if (/^bearer\s/i.test(headers.get("authorization"))) return false;
  return isPublicReadable(mode, verb, template);
}

function emit(ctx, res, workspaceFlag = null) {
  if (res.event) {
    ctx.broadcast(ctx.boardId, res.event);
    if (workspaceFlag !== null) ctx.broadcastWorkspace(ctx.caller, ctx.boardId, workspaceFlag);
  }
  return res;
}

function resolveCardAtRevision(store, boardId, card, revSha) {
  if (!revSha || !/^[0-9a-f]{7,64}$/i.test(revSha)) return card;
  const hist = store.cardContentAt(boardId, card.id, revSha);
  return hist === null ? card : { ...card, content: hist };
}

async function authorizeSandbox(ctx, cardId, resolveCaller, renderTokens) {
  if (await resolveCaller(ctx.request, ctx.url.pathname)) return;
  const rt = ctx.url.searchParams.get("rt");
  if (rt && renderTokens.verify(rt, ctx.boardId, cardId)) return;
  throw new StorageError(401, "unauthorized", "missing bearer token or render token");
}

async function handleSandboxRoute(ctx, cardId, resolveCaller, renderTokens) {
  await authorizeSandbox(ctx, cardId, resolveCaller, renderTokens);
  const card = ctx.store.getCard(ctx.boardId, cardId);
  if (!card) throw new StorageError(404, "not_found", `card ${cardId} not found`);
  const renderCard = resolveCardAtRevision(ctx.store, ctx.boardId, card, ctx.url.searchParams.get("rev"));
  const palette = ctx.url.searchParams.get("palette") || ctx.store.getBoardState(ctx.boardId).palette;
  const html = renderSandboxHtml(renderCard, palette, ctx.origin);
  return text(200, ctx.method === "HEAD" ? null : html, "text/html; charset=utf-8", {
    "content-security-policy": sandboxCsp(ctx.origin),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
}

async function handleAssetUpload(ctx) {
  requireScope(ctx.caller, "write");
  const contentType = ctx.request.headers.get("content-type") ?? "";
  const bytes = new Uint8Array(await ctx.request.arrayBuffer());
  const envelope = workerUploadType(contentType).mime === "application/json" ? workerEnvelope(bytes) : null;
  return json(201, await (envelope ? ctx.assets.uploadEnvelope(envelope) : ctx.assets.upload(bytes, contentType)), NO_STORE);
}

function handleSseStream(ctx) {
  requireScope(ctx.caller, "read");
  const since = Number(ctx.url.searchParams.get("since") ?? ctx.request.headers.get("last-event-id") ?? "0") || 0;
  const exclude = ctx.caller.kind === "human" ? null : ctx.caller.instance;
  const replay = ctx.store.replayEvents(ctx.boardId, since, exclude);
  const body = [": ok\n\n", ...replay.events.map((ev) => `id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)].join("");
  return text(200, body, "text/event-stream; charset=utf-8", { "cache-control": "no-cache", "x-accel-buffering": "no" });
}

function handleWsUpgrade(ctx) {
  requireScope(ctx.caller, "read");
  if (!ctx.acceptWebSocket) throw new StorageError(501, "unavailable", "WebSocket transport not configured");
  const since = Number(ctx.url.searchParams.get("since") ?? "0") || 0;
  const exclude = ctx.caller.kind === "human" ? null : ctx.caller.instance;
  return ctx.acceptWebSocket(ctx.boardId, ctx.caller.instance, ctx.store.replayEvents(ctx.boardId, since, exclude).events);
}

const EXACT_ROUTES = {
  "GET /health": (c) => {
    const state = c.store.getBoardState(c.boardId);
    return json(200, { status: "ok", storage: "cloudflare-do-sqlite+r2", head: state.head, seq: state.seq, palette: state.palette, capture: { available: false, reason: "cloudflare-workers" }, heldConnections: c.getSocketCount() });
  },
  "GET /guide": (c) => {
    requireScope(c.caller, "read");
    const agent = c.caller.kind === "agent" && c.caller !== PUBLIC_READER && /^Bearer\s+/i.test(c.request.headers.get("authorization") ?? "");
    const guide = agent ? c.store.designGuide(CF_DESIGN_GUIDE, c.caller) : CF_DESIGN_GUIDE;
    return text(200, guide, "text/markdown; charset=utf-8", NO_STORE);
  },
  "GET /llms.txt": (c) => (requireScope(c.caller, "read"), text(200, `# Draugh (Cloudflare)\n\nAPI: ${c.origin}/v1/board\nMCP: POST ${c.origin}/mcp\nGuide: GET ${c.origin}/guide\n`)),
  "GET /setup": (c) => (requireScope(c.caller, "read"), text(200, `## Draugh (Cloudflare)\n\n\`\`\`sh\nexport DRAUGH_URL=${c.origin}\n\`\`\`\n`, "text/markdown; charset=utf-8")),
  "GET /mcp": () => json(405, { error: { code: "bad_request", message: "Draugh MCP is stateless; use POST /mcp" } }),
  "POST /mcp": async (c) => {
    if (c.caller.apiOnly) throw new StorageError(403, "forbidden", "This token is for the HTTP API only");
    const reply = await handleMcpPayload(await readJson(c.request), c);
    return reply === null ? new Response(null, { status: 202 }) : json(200, reply, NO_STORE);
  },
  "POST /auth/oauth": async (c) => {
    requireHuman(c.caller);
    if (!c.oauth) throw new StorageError(404, "not_found", "OAuth disabled");
    const origin = c.request.headers.get("origin");
    if ((origin && origin !== c.origin) || c.request.headers.get("content-type")?.split(";")[0] !== "application/json")
      throw new StorageError(403, "forbidden", "Expected same-origin JSON");
    const result = await reviewOAuth(c.oauth, c.enrollment, c.caller, await readJson(c.request));
    return privateResponse(result);
  },
  "GET /auth/me": ({ caller, oauth }) => json(200, {
    ...(oauth && caller.kind === "human" && {oauth:true}),
    ...callerIdentity(caller), provider: caller.kind === "human" ? "cloudflare" : "token",
  }, NO_STORE),
  "GET /auth/pending": (c) => (requireHuman(c.caller), json(200, { pending: c.store.pending() }, NO_STORE)),
  "POST /auth/deny": async (c) => {
    requireHuman(c.caller);
    return json(200, { denied: c.store.deny((await readJson(c.request)).userCode) }, NO_STORE);
  },
  "POST /auth/approve": async (c) => {
    requireHuman(c.caller);
    const body = await readJson(c.request);
    return json(200, c.store.approveEnrollment(body.userCode, body.scopes, c.caller.instance), NO_STORE);
  },
  "POST /auth/revoke": async (c) => {
    requireHuman(c.caller);
    const { instance } = await readJson(c.request);
    const revoked = c.store.revokeGrant(instance);
    c.closeSockets(instance);
    return json(200, { revoked }, NO_STORE);
  },
  "POST /auth/grants": async (c) => {
    requireHuman(c.caller);
    const grant = await c.store.issueGrant(await readJson(c.request), c.caller.instance);
    c.closeSockets(grant.instance);
    return json(201, grant, NO_STORE);
  },
  "GET /auth/grants": (c) => (requireHuman(c.caller), json(200, { grants: c.store.listGrants() }, NO_STORE)),
  "GET /v1/workspace": (c) => (requireScope(c.caller, "read"), json(200, c.store.workspaceView(), NO_STORE)),
  "POST /v1/browser-log": async (c) => {
    requireHuman(c.caller);
    const entry = decodeBrowserLog(parseJson(await readPublicText(c.request)));
    if (entry === null) throw new StorageError(400, "bad_request", "invalid browser log entry");
    writeBrowserLog(entry, c.caller.instance, c.request.headers.get("user-agent"));
    return json(202, { logged: true });
  },
  "GET /v1/feed": (c) => (requireScope(c.caller, "read"), json(200, c.store.recentFeed(c.url.searchParams.get("limit")), NO_STORE)),
  "POST /v1/projects": async (c) => {
    requireScope(c.caller, "write");
    const project = c.store.createProject((await readJson(c.request)).name);
    c.broadcastWorkspace(c.caller, null, false);
    return json(201, project);
  },
  "POST /v1/boards": async (c) => {
    requireScope(c.caller, "write");
    const board = c.store.createBoard(await readJson(c.request));
    c.broadcastWorkspace(c.caller, board.id, false);
    return json(201, board);
  },
  "GET /v1/board": (c) => {
    requireScope(c.caller, "read");
    const readonly = !c.caller.scopes.has("write");
    const headers = !readonly && c.caller.kind === "human" ? { ...NO_STORE, "X-Draugh-Layout-Owner": c.caller.instance } : NO_STORE;
    return json(200, c.store.boardView(c.boardId, { sandboxOrigin: c.origin, signRenderToken: c.signRenderToken, readonly }), headers);
  },
  // Workers have no reservations, and null tells the web app to stop asking.
  "GET /v1/reservations": (c) => (requireScope(c.caller, "read"), json(200, { reservations: null }, NO_STORE)),
  "PUT /v1/palette": async (c) => (requireScope(c.caller, "write"), json(200, emit(c, c.store.setPalette(c.boardId, (await readJson(c.request)).palette, c.caller)).value)),
  "PUT /v1/board/palette": async (c) => (requireScope(c.caller, "write"), json(200, emit(c, c.store.setPalette(c.boardId, (await readJson(c.request)).palette, c.caller)).value)),
  "GET /v1/board/history": (c) => (requireScope(c.caller, "read"), json(200, { snapshots: c.store.boardHistory(c.boardId, c.url.searchParams.get("limit")) }, NO_STORE)),
  "POST /v1/board/restore": async (c) => {
    requireScope(c.caller, "write");
    const res = emit(c, c.store.restoreBoard(c.boardId, (await readJson(c.request)).targetSha, c.caller), false);
    return json(200, { sha: res.state.head, seq: res.state.seq });
  },
  "PUT /v1/board/canvas": async (c) => (requireScope(c.caller, "write"), json(200, emit(c, c.store.setHumanCanvas(c.boardId, await readJson(c.request), c.caller)).value)),
  "PATCH /v1/board/canvas": async (c) => (requireScope(c.caller, "edit"), json(200, emit(c, c.store.mutateCanvas(c.boardId, await readJson(c.request), c.caller)).value)),
  "POST /v1/canvas/primitives": async (c) => (requireScope(c.caller, "edit"), json(200, emit(c, c.store.setAgentPrimitives(c.boardId, await readJson(c.request), c.caller)).value)),
  "POST /v1/edges": async (c) => (requireScope(c.caller, "edit"), json(200, emit(c, c.store.setEdge(c.boardId, await readJson(c.request), true, c.caller)).value)),
  "DELETE /v1/edges": async (c) => (requireScope(c.caller, "edit"), json(200, emit(c, c.store.setEdge(c.boardId, await readJson(c.request), false, c.caller)).value)),
  "POST /v1/viewport/focus": async (c) => {
    requireScope(c.caller, "write");
    const body = await readJson(c.request);
    const ev = { seq: 0, type: "viewport.focus", at: new Date().toISOString(), instance: c.caller.instance, authorKind: c.caller.kind, boardId: c.boardId, cardId: body.cardId ?? null, markId: null, ...(body.bounds ? { bounds: body.bounds } : {}) };
    c.broadcast(c.boardId, ev);
    return json(200, { focused: true, cardId: ev.cardId, bounds: body.bounds ?? null });
  },
  "GET /v1/trace": (c) => (requireScope(c.caller, "read"), json(200, c.store.readTrace(c.boardId, c.url.searchParams.get("limit")), NO_STORE)),
  "POST /v1/trace": async (c) => {
    requireScope(c.caller, "write-or-edit");
    const res = c.store.syncTrace(c.boardId, await readJson(c.request), c.caller);
    c.broadcast(c.boardId, { seq: 0, type: "trace.updated", at: new Date().toISOString(), instance: c.caller.instance, authorKind: c.caller.kind, boardId: c.boardId, cardId: null, markId: null });
    return json(200, res);
  },
  "POST /v1/test-card": async (c) => (requireScope(c.caller, "write"), json(200, emit(c, await c.store.sendTestCard(c.boardId, c.caller), false).view)),
  "POST /v1/cards/revert": async (c) => (requireScope(c.caller, "edit"), json(200, emit(c, await c.store.revertCard(c.boardId, await readJson(c.request), c.caller)).view)),
  "GET /v1/marks": (c) => {
    requireScope(c.caller, "read");
    const query = Object.fromEntries(c.url.searchParams);
    if (query.since !== undefined) query.since = Number(query.since);
    if (query.limit !== undefined) query.limit = Number(query.limit);
    return json(200, c.store.listMarks(c.boardId, query, c.request.headers.get("accept") === "application/json"), NO_STORE);
  },
  "POST /v1/marks": async (c) => (requireScope(c.caller, "write"), json(201, emit(c, c.store.createMark(c.boardId, { idempotencyKey: c.request.headers.get("idempotency-key"), ...(await readJson(c.request)) }, c.caller), true).value)),
  "POST /v1/feedback/submit": async (c) => {
    requireScope(c.caller, "write");
    const result = await c.store.submitFeedback(c.boardId, await readJson(c.request), c.caller, c.request.headers.get("idempotency-key"));
    return json(200, emit(c, result).value);
  },
  "POST /v1/assets": handleAssetUpload,
  "GET /v1/ws": handleWsUpgrade,
  "GET /v1/stream": handleSseStream,
};

function requireCard(c, id) {
  requireScope(c.caller, "read");
  const card = c.store.getCard(c.boardId, id);
  if (!card) throw new StorageError(404, "not_found", `card ${id} not found`);
  return card;
}

function preconditionFields(headers) {
  if (headers.get("if-none-match") === "*") return { baseVersion: null };
  const ifMatch = headers.get("if-match");
  return ifMatch === null ? {} : { baseVersion: ifMatch.replace(/^(?:W\/)?"?([^"]*)"?$/, "$1") };
}

async function handleCardWrite(c, id, status, op, precondition = {}) {
  requireScope(c.caller, op === "putCard" ? "write-or-edit" : "write");
  const body = { ...(await readJson(c.request)), ...precondition };
  const idem = c.request.headers.get("idempotency-key") ?? body.idempotencyKey ?? "";
  return json(status, emit(c, await c.store[op](c.boardId, id, body, c.caller, idem), false).view);
}

const PATTERN_ROUTES = [
  { method: "PATCH", re: /^\/v1\/projects\/([^/]+)$/, run: async (c, id) => { requireScope(c.caller, "edit"); const p = c.store.updateProject(id, await readJson(c.request)); c.broadcastWorkspace(c.caller, null, false); return json(200, p); } },
  { method: "DELETE", re: /^\/v1\/projects\/([^/]+)$/, run: (c, id) => { requireHuman(c.caller); const r = c.store.deleteProject(id); c.broadcastWorkspace(c.caller, null, false); return json(200, r); } },
  { method: "PATCH", re: /^\/v1\/boards\/([^/]+)$/, run: async (c, id) => { requireScope(c.caller, "edit"); const b = c.store.updateBoard(id, await readJson(c.request)); c.broadcastWorkspace(c.caller, b.id, false); return json(200, b); } },
  { method: "DELETE", re: /^\/v1\/boards\/([^/]+)$/, run: (c, id) => { requireHuman(c.caller); const r = c.store.deleteBoard(id); c.broadcastWorkspace(c.caller, id, false); return json(200, r); } },
  { method: "PATCH", re: /^\/v1\/cards\/([^/]+)\/frame$/, run: async (c, id) => { requireScope(c.caller, "edit"); const card = emit(c, c.store.patchCardFrame(c.boardId, id, await readJson(c.request), c.caller)).value; return json(200, { id: card.id, frame: card.frame, seq: card.seq }); } },
  { method: "GET", re: /^\/v1\/cards\/([^/]+)\/history$/, run: (c, id) => (requireScope(c.caller, "read"), json(200, { revisions: c.store.cardHistory(c.boardId, id, c.url.searchParams.get("limit")) }, NO_STORE)) },
  { method: "GET", re: /^\/v1\/cards\/([^/]+)\/markdown$/, run: (c, id) => text(200, cardToMarkdown(requireCard(c, id), c.origin, c.boardId), "text/markdown; charset=utf-8") },
  { method: "POST", re: /^\/v1\/cards\/([^/]+)\/fork$/, run: (c, id) => handleCardWrite(c, id, 200, "forkCard") },
  {
    method: "GET",
    re: /^\/v1\/cards\/([^/]+)$/,
    run: (c, id) => {
      const card = requireCard(c, id);
      if (c.url.searchParams.get("raw") === "1" && c.request.headers.get("accept") !== "application/json") return text(200, card.content, "text/plain; charset=utf-8");
      return json(200, { id: card.id, kind: card.kind, title: card.title, frame: card.frame, baseVersion: card.baseVersion, rev: card.rev, seq: card.seq, content: card.content, totalBytes: Buffer.byteLength(card.content), truncated: false, rawUrl: `/v1/cards/${encodeURIComponent(card.id)}?raw=1` });
    },
  },
  { method: "PUT", re: /^\/v1\/cards\/([^/]+)$/, run: (c, id) => handleCardWrite(c, id, 200, "putCard", preconditionFields(c.request.headers)) },
  { method: "DELETE", re: /^\/v1\/cards\/([^/]+)$/, run: (c, id) => (requireScope(c.caller, "write"), json(200, emit(c, c.store.deleteCard(c.boardId, id, c.caller), false).value)) },
  { method: "POST", re: /^\/v1\/marks\/([^/]+)\/reply$/, run: async (c, id) => {
    requireScope(c.caller, "write");
    const mark = emit(c, c.store.replyMark(c.boardId, id, await readJson(c.request), c.caller)).value;
    return json(200, c.request.headers.get("accept") === "application/json" ? { mark } : mark);
  } },
  { method: "POST", re: /^\/v1\/marks\/([^/]+)\/resolve$/, run: (c, id) => (requireScope(c.caller, "edit"), json(200, emit(c, c.store.resolveMark(c.boardId, id, c.caller), true).value)) },
  { method: "PATCH", re: /^\/v1\/marks\/([^/]+)$/, run: async (c, id) => (requireScope(c.caller, "edit"), json(200, emit(c, c.store.updateMark(c.boardId, id, await readJson(c.request), c.caller)).value)) },
  { method: "GET", re: /^\/a\/([^/]+)$/, run: (c, id) => (requireScope(c.caller, "read"), c.assets.serve(id, c.request)) },
  { method: "HEAD", re: /^\/a\/([^/]+)$/, run: (c, id) => (requireScope(c.caller, "read"), c.assets.serve(id, c.request)) },
  {
    method: "GET",
    re: /^\/p\/([^/]+)$/,
    run: (c, id) => {
      const card = requireCard(c, id);
      const { html, csp } = renderCardPermalink({ card, boardId: c.boardId, origin: c.origin, renderToken: c.signRenderToken ? c.signRenderToken(c.boardId, card.id) : undefined });
      return text(200, html, "text/html; charset=utf-8", { "content-security-policy": csp, "cache-control": "no-store" });
    },
  },
];

function matchPatternRoute(method, pathname) {
  for (const route of PATTERN_ROUTES) {
    if (route.method !== method) continue;
    const match = route.re.exec(pathname);
    if (match) return { run: route.run, id: decodeURIComponent(match[1]) };
  }
  return null;
}

export function createWorkspaceRouter({
  store,
  assets,
  env = {},
  broadcast = () => {},
  broadcastWorkspace = () => {},
  acceptWebSocket = null,
  closeSockets = () => {},
  getSocketCount = () => 0,
}) {
  const renderTokens = createRenderTokenCodec(env.DRAUGH_RENDER_SECRET || env.DRAUGH_OWNER_TOKEN || "draugh-cf-render-secret");
  const publicRead = env.DESK_PUBLIC_READ === "board" || env.DESK_PUBLIC_READ === "full" ? env.DESK_PUBLIC_READ : "off";

  async function resolveToken(token, oauthMcp = false) {
    if (!token) return null;
    if (env.DRAUGH_OWNER_TOKEN && safeEqualString(token, env.DRAUGH_OWNER_TOKEN)) {
      return { kind: "human", instance: "owner@cloudflare", scopes: ALL_SCOPES };
    }
    return store.verifyGrantToken(token, oauthMcp);
  }

  async function resolveCaller(request, pathname) {
    const caller = await resolveToken(extractRequestToken(request), pathname === "/mcp");
    if (caller || pathname.startsWith("/auth/")) return caller;
    return isPublicRead(publicRead, request, pathname) ? PUBLIC_READER : null;
  }

  async function enrollMcp({ request, enrollment }) {
    if (env.CF_ALLOW_ENROLLMENT !== "true") throw new StorageError(401, "unauthorized", "MCP enrollment disabled");
    const reply = await enrollmentRpc(parseJson(await readPublicText(request)), enrollment);
    return reply === null ? new Response(null, { status: 202 }) : json(200, reply, NO_STORE);
  }

  async function oauthResponse({request, method, url, oauth, enrollment}) {
    const type = request.headers.get("content-type")?.split(";")[0] ?? "";
    const body = method === "POST" ? await readPublicText(request) : "";
    return privateResponse(await publicOAuth(oauth, enrollment, method, url, type, body));
  }

  async function verifyToken(request) {
    const caller = await resolveToken((await readJson(request)).token);
    return caller ? json(200, { valid: true, kind: caller.kind, instance: caller.instance }, NO_STORE) : json(401, { valid: false }, NO_STORE);
  }

  async function handlePreAuth(ctx) {
    const { method, url, request } = ctx;
    if (ctx.oauth && oauthPaths.has(url.pathname)) return oauthResponse(ctx);
    if (method === "POST" && url.pathname === "/internal/verify-token") return verifyToken(request);
    if (method === "POST" && url.pathname === "/mcp/enroll") return enrollMcp(ctx);
    const isRead = ["GET", "HEAD"].includes(method);
    const sandboxMatch = isRead ? /^\/s\/([^/]+)$/.exec(url.pathname) : null;
    return sandboxMatch ? handleSandboxRoute(ctx, decodeURIComponent(sandboxMatch[1]), resolveCaller, renderTokens) : null;
  }

  function unauthorized({oauth, url}) {
    if (oauth && url.pathname === "/mcp")
      return json(401, {error:{code:"unauthorized",message:"MCP authentication required"}}, {...NO_STORE,"www-authenticate":oauthChallenge(oauth.resource)});
    throw new StorageError(401, "unauthorized", "missing bearer token or session cookie");
  }

  const boardFor = (url, request) => url.searchParams.get("board")?.trim() || request.headers.get("x-desk-board")?.trim() || DEFAULT_BOARD_ID;
  const secret = env.DESK_OAUTH_SECRET;
  if (secret && secret.length < 32) throw new Error("DESK_OAUTH_SECRET needs 32 or more characters");
  return async function handleRequest(request) {
    const url = new URL(request.url);
    const boardId = boardFor(url, request);
    const oauth = secret ? { resource: url.origin + "/mcp", approvalBase: url.origin, secret } : undefined;
    const enrollment = {
      enroll: async (req) => store.enrollAgent(req, url.origin),
      approveOAuth: async (...args) => store.approveOAuth(...args),
      pollEnrollment: async (id) => {
        const reply = await store.pollEnrollment(id);
        // Collecting an approval replaces the identity's previous token, so its open sockets end here.
        if (reply.status === "approved") closeSockets(reply.instance);
        return reply;
      },
    };
    const baseCtx = { oauth, enrollment, request, url, method: request.method, origin: url.origin, boardId, store, assets, broadcast, broadcastWorkspace, acceptWebSocket, closeSockets, getSocketCount };
    try {
      const pre = await handlePreAuth(baseCtx);
      if (pre) return pre;
      const caller = await resolveCaller(request, url.pathname);
      if (!caller) return unauthorized(baseCtx);
      const ctx = { ...baseCtx, caller, signRenderToken: publicRead === "off" ? (bId, cId) => renderTokens.sign(bId, cId) : null };
      const exact = EXACT_ROUTES[`${request.method} ${url.pathname}`];
      if (exact) return await exact(ctx);
      const matched = matchPatternRoute(request.method, url.pathname);
      if (matched) return await matched.run(ctx, matched.id);
      throw new StorageError(404, "not_found", `route not found: ${request.method} ${url.pathname}`);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
