import { callerIdentity, hasScope } from "../../src/adapters/auth/grant.ts";
import { EVENTS_METHODS } from "../../src/adapters/mcp/events.ts";
import { WORKER_HOUSE_STYLE } from "../../src/adapters/cloudflare/house-style.ts";
// Streamable HTTP MCP (JSON-RPC 2.0) adapter for the Cloudflare Durable Object workspace.

import { PALETTES, StorageError } from "./board-storage.mjs";

const PROTOCOL_VERSION = "2025-03-26";

export const CF_DESIGN_GUIDE = `# Draugh Design Guide (Cloudflare Edition)

${WORKER_HOUSE_STYLE}

## Cards

- **Write clean, focused cards** (\`html\`, \`md\`, \`diff\`, \`code\`, \`json\`, \`terminal\`, \`shader\`, \`trace\`).
- **Use theme CSS variables** (\`--desk-ground\`, \`--desk-surface\`, \`--desk-ink\`, \`--desk-soft\`, \`--desk-rule\`, \`--desk-accent\`) so cards re-theme cleanly across Light, Cream Peach, Black, Night, and Claude.
- **Keep cards self-contained**: scripts/styles may be inline or loaded from allowlisted CDNs (\`cdnjs.cloudflare.com\`, \`esm.sh\`, \`cdn.jsdelivr.net\`, \`unpkg.com\`).
- **Review loop**: read \`userFeedback[]\` returned on writes or call \`list_marks\`, acknowledge via \`ack_mark\`, and revise cards via \`write_card\`.
`;

const toolSpec = (name, description, properties = {}, required = []) => ({
  name,
  description,
  inputSchema: { type: "object", ...(required.length > 0 ? { required } : {}), properties },
});

const TOOLS = [
  toolSpec("get_design_guide", "Read the design guide before publishing and again when the saved house style changes."),
  toolSpec("board_snapshot", "Read the current board snapshot without card bodies.", { board: { type: "string" } }),
  toolSpec("read_card", "Read one card's content, frame, baseVersion, and revision.", { id: { type: "string" }, board: { type: "string" }, raw: { type: "boolean" } }, ["id"]),
  toolSpec("write_card", "Create or update a card on the board.", { id: { type: "string" }, kind: { type: "string" }, title: { type: "string" }, content: { type: "string" }, baseVersion: { type: ["string", "null"] }, frame: { type: "object" }, edges: { type: "array" }, kits: { type: "array" }, meta: { type: "object" }, message: { type: "string" }, idempotencyKey: { type: "string" }, board: { type: "string" } }, ["id", "kind", "title", "content"]),
  toolSpec("place_card", "Move or resize an existing card's frame.", { id: { type: "string" }, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" }, zIndex: { type: "integer" }, heightMode: { type: "string" }, board: { type: "string" } }, ["id"]),
  toolSpec("delete_card", "Delete a card and its touching edges.", { id: { type: "string" }, board: { type: "string" } }, ["id"]),
  toolSpec("card_history", "List saved revisions for a card.", { id: { type: "string" }, limit: { type: "integer" }, board: { type: "string" } }, ["id"]),
  toolSpec("revert_card", "Revert a card to a previous revision SHA.", { cardId: { type: "string" }, targetSha: { type: "string" }, idempotencyKey: { type: "string" }, board: { type: "string" } }, ["cardId", "targetSha"]),
  toolSpec("fork_card", "Create a variant card linked from a source card.", { sourceId: { type: "string" }, id: { type: "string" }, title: { type: "string" }, content: { type: "string" }, idempotencyKey: { type: "string" }, board: { type: "string" } }, ["sourceId"]),
  toolSpec("send_test_card", "Publish an idempotent welcome card to verify the connection.", { board: { type: "string" } }),
  toolSpec("list_marks", "List marks and sticky notes. Start with cursor='' and pass nextCursor with the same filters until null. Use the final nextSeq as since for later changes.", {
    status: { type: "string", enum: ["open", "resolved", "all"] },
    cardId: { type: "string" },
    authorKind: { type: "string", enum: ["human", "agent"] },
    since: { type: "integer", minimum: 0 },
    cursor: { type: "string" },
    limit: { type: "integer", description: "Without cursor, pages include all ties at the limit." },
    board: { type: "string" },
  }),
  toolSpec("ack_mark", "Acknowledge or reply to a mark (seen | working | addressed).", { id: { type: "string" }, status: { type: "string" }, reply: { type: "string" }, board: { type: "string" } }, ["id", "status"]),
  toolSpec("create_note", "Place a cobalt agent sticky note on the board.", { text: { type: "string" }, cardId: { type: "string" }, anchor: { type: "object" }, board: { type: "string" } }, ["text"]),
  toolSpec("update_note", "Edit an existing sticky note.", { id: { type: "string" }, text: { type: "string" }, board: { type: "string" } }, ["id", "text"]),
  toolSpec("resolve_note", "Resolve a note/mark.", { id: { type: "string" }, board: { type: "string" } }, ["id"]),
  toolSpec("connect_cards", "Add or remove a lineage edge between two cards.", { from: { type: "string" }, to: { type: "string" }, disconnect: { type: "boolean" }, board: { type: "string" } }, ["from", "to"]),
  toolSpec("canvas_draw", "Add or clear cobalt agent canvas primitives. Clear removes the given ids, or everything without ids.", { action: { type: "string", enum: ["add", "clear"] }, primitives: { type: "array" }, ids: { type: "array" }, board: { type: "string" } }),
  toolSpec("mutate_canvas", "Upsert, patch or delete canvas shapes and frames. In a patch, dx and dy move an item and null clears a field. With changesOnly, the reply lists only what changed.", { changesOnly: { type: "boolean" }, upsertShapes: { type: "array" }, patchShapes: { type: "array" }, deleteShapeIds: { type: "array" }, upsertFrames: { type: "array" }, patchFrames: { type: "array" }, deleteFrameIds: { type: "array" }, board: { type: "string" } }),
  toolSpec("focus_viewport", "Smoothly glide connected browsers to a card or bounds.", { cardId: { type: "string" }, bounds: { type: "object" }, board: { type: "string" } }),
  {
    ...toolSpec("get_identity", "Check this connection’s authenticated Draugh instance, caller kind and granted scopes before acting."),
    inputSchema: { type: "object", additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  toolSpec("list_projects", "List workspace projects and boards."),
  toolSpec("create_project", "Create a workspace project.", { name: { type: "string" } }, ["name"]),
  toolSpec("create_board", "Create a new board inside a project.", { name: { type: "string" }, projectId: { type: "string" }, id: { type: "string" } }, ["name"]),
  toolSpec("rename_board", "Change a board's name. Its id, link and contents stay the same.", { boardId: { type: "string" }, name: { type: "string" } }, ["name"]),
  toolSpec("settle_board", "Mark a board settled or active.", { boardId: { type: "string" }, settled: { type: "boolean" } }, ["boardId", "settled"]),
  toolSpec("board_history", "List board-level snapshot revisions.", { limit: { type: "integer" }, board: { type: "string" } }),
  toolSpec("restore_board", "Restore a board to a previous snapshot SHA.", { targetSha: { type: "string" }, board: { type: "string" } }, ["targetSha"]),
  toolSpec("board_feed", "Read recent cross-board activity events.", { limit: { type: "integer" } }),
  toolSpec("read_trace", "Read board Timeline trace steps.", { limit: { type: "integer" }, board: { type: "string" } }),
  toolSpec("sync_trace", "Sync trace steps into the board Timeline.", { source: { type: "string" }, steps: { type: "array" }, board: { type: "string" } }, ["steps"]),
  toolSpec("set_palette", `Switch board palette (${PALETTES.join(" | ")}).`, { palette: { type: "string" }, board: { type: "string" } }, ["palette"]),
  toolSpec("upload_asset", "Upload a base64-encoded asset to R2 under /a/<id>.<ext>, with contentType or filename.", { contentType: { type: "string" }, filename: { type: "string" }, dataBase64: { type: "string" } }, ["dataBase64"]),
];

const jsonRpcResult = (id, result) => ({ jsonrpc: "2.0", id, result });
const jsonRpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolOk = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const toolErr = (message) => ({ isError: true, content: [{ type: "text", text: message }] });

function requireScope(caller, scope) {
  if (!hasScope(caller.scopes, scope)) throw new StorageError(403, "forbidden", `caller lacks required scope: ${scope}`);
}

function emitBoardResult(ctx, boardId, res, workspaceFlag = null) {
  if (res.event) {
    ctx.broadcast(boardId, res.event);
    if (workspaceFlag !== null) ctx.broadcastWorkspace(ctx.caller, boardId, workspaceFlag);
  }
  return res.view ?? res.value;
}

function updateBoard(ctx, boardId, patch) {
  const board = ctx.store.updateBoard(boardId, patch);
  ctx.broadcastWorkspace(ctx.caller, board.id, false);
  return board;
}

const TOOL_HANDLERS = {
  get_identity: {
    scope: "read",
    run: (c, _board, args) => {
      if (Object.keys(args).length) throw new Error("Invalid arguments for get_identity");
      return callerIdentity(c.caller);
    },
  },
  get_design_guide: {
    scope: "read",
    run: (c) => ({ markdown: c.store.designGuide(CF_DESIGN_GUIDE, c.caller) }),
  },
  board_snapshot: { scope: "read", run: (c, b) => c.store.boardView(b, { sandboxOrigin: c.origin, signRenderToken: c.signRenderToken }) },
  read_card: {
    scope: "read",
    run: (c, b, a) => {
      const card = c.store.getCard(b, a.id);
      if (!card) throw new StorageError(404, "not_found", `card ${a.id} not found`);
      const content = !a.raw && card.content.length > 32000 ? card.content.slice(0, 32000) : card.content;
      return { id: card.id, kind: card.kind, title: card.title, frame: card.frame, baseVersion: card.baseVersion, rev: card.rev, seq: card.seq, content, truncated: content.length < card.content.length, rawUrl: `/v1/cards/${encodeURIComponent(card.id)}?raw=1` };
    },
  },
  write_card: { scope: "write-or-edit", run: async (c, b, a) => emitBoardResult(c, b, await c.store.putCard(b, a.id, a, c.caller, a.idempotencyKey), false) },
  place_card: {
    scope: "edit",
    run: (c, b, a) => {
      const card = emitBoardResult(c, b, c.store.patchCardFrame(b, a.id, a, c.caller));
      return { id: card.id, frame: card.frame, seq: card.seq };
    },
  },
  delete_card: { scope: "write", run: (c, b, a) => emitBoardResult(c, b, c.store.deleteCard(b, a.id, c.caller), false) },
  card_history: { scope: "read", run: (c, b, a) => ({ revisions: c.store.cardHistory(b, a.id, a.limit) }) },
  revert_card: { scope: "edit", run: async (c, b, a) => emitBoardResult(c, b, await c.store.revertCard(b, a, c.caller)) },
  fork_card: { scope: "write", run: async (c, b, a) => emitBoardResult(c, b, await c.store.forkCard(b, a.sourceId, a, c.caller, a.idempotencyKey), false) },
  send_test_card: { scope: "write", run: async (c, b) => emitBoardResult(c, b, await c.store.sendTestCard(b, c.caller), false) },
  list_marks: { scope: "read", run: (c, b, a) => c.store.listMarks(b, a) },
  ack_mark: { scope: "write", run: (c, b, a) => emitBoardResult(c, b, c.store.replyMark(b, a.id, { status: a.status, reply: a.reply }, c.caller)) },
  create_note: { scope: "write", run: (c, b, a) => emitBoardResult(c, b, c.store.createMark(b, { text: a.text, target: { cardId: a.cardId ?? null, x: 0, y: 0, w: 0, h: 0 }, anchor: a.anchor }, c.caller)) },
  update_note: { scope: "edit", run: (c, b, a) => emitBoardResult(c, b, c.store.updateMark(b, a.id, { text: a.text }, c.caller)) },
  resolve_note: { scope: "edit", run: (c, b, a) => emitBoardResult(c, b, c.store.resolveMark(b, a.id, c.caller), true) },
  connect_cards: { scope: "edit", run: (c, b, a) => emitBoardResult(c, b, c.store.setEdge(b, { from: a.from, to: a.to }, !a.disconnect, c.caller)) },
  canvas_draw: { scope: "edit", run: (c, b, a) => emitBoardResult(c, b, c.store.setAgentPrimitives(b, a, c.caller)) },
  mutate_canvas: { scope: "edit", run: (c, b, a) => emitBoardResult(c, b, c.store.mutateCanvas(b, a, c.caller)) },
  focus_viewport: {
    scope: "write",
    run: (c, b, a) => {
      const ev = { seq: 0, type: "viewport.focus", at: new Date().toISOString(), instance: c.caller.instance, authorKind: c.caller.kind, boardId: b, cardId: a.cardId ?? null, markId: null, ...(a.bounds ? { bounds: a.bounds } : {}) };
      c.broadcast(b, ev);
      return { focused: true, cardId: ev.cardId, bounds: a.bounds ?? null };
    },
  },
  list_projects: { scope: "read", run: (c) => c.store.workspaceView() },
  create_project: {
    scope: "write",
    run: (c, _b, a) => {
      const project = c.store.createProject(a.name);
      c.broadcastWorkspace(c.caller, null, false);
      return project;
    },
  },
  create_board: {
    scope: "write",
    run: (c, _b, a) => {
      const board = c.store.createBoard({ projectId: a.projectId, name: a.name, id: a.id });
      c.broadcastWorkspace(c.caller, board.id, false);
      return board;
    },
  },
  rename_board: { scope: "edit", run: (c, b, a) => updateBoard(c, b, { name: a.name ?? null }) },
  settle_board: { scope: "edit", run: (c, _b, a) => updateBoard(c, a.boardId, { settled: Boolean(a.settled) }) },
  board_history: { scope: "read", run: (c, b, a) => ({ snapshots: c.store.boardHistory(b, a.limit) }) },
  restore_board: {
    scope: "write",
    run: (c, b, a) => {
      const res = c.store.restoreBoard(b, a.targetSha, c.caller);
      emitBoardResult(c, b, res, false);
      return { sha: res.state.head, seq: res.state.seq };
    },
  },
  board_feed: { scope: "read", run: (c, _b, a) => c.store.recentFeed(a.limit) },
  read_trace: { scope: "read", run: (c, b, a) => c.store.readTrace(b, a.limit) },
  sync_trace: {
    scope: "write-or-edit",
    run: (c, b, a) => {
      const res = c.store.syncTrace(b, a, c.caller);
      c.broadcast(b, { seq: 0, type: "trace.updated", at: new Date().toISOString(), instance: c.caller.instance, authorKind: c.caller.kind, boardId: b, cardId: null, markId: null });
      return res;
    },
  },
  set_palette: { scope: "write", run: (c, b, a) => emitBoardResult(c, b, c.store.setPalette(b, a.palette, c.caller)) },
  upload_asset: { scope: "write", run: (c, _b, a) => c.assets.uploadEnvelope(a) },
};

function resolveBoardArg(args, fallback) {
  const board = args.boardId ?? args.board;
  return typeof board === "string" && board.trim() ? board.trim() : fallback;
}

async function callTool(id, params, ctx) {
  const name = params && typeof params.name === "string" ? params.name : null;
  if (!name) return jsonRpcError(id, -32602, "missing tool name");
  const entry = TOOL_HANDLERS[name];
  if (!entry) return jsonRpcResult(id, toolErr(`unknown tool: ${name}`));
  const args = params.arguments ?? {};
  try {
    requireScope(ctx.caller, entry.scope);
    const data = await entry.run(ctx, resolveBoardArg(args, ctx.boardId), args);
    return jsonRpcResult(id, name === "get_identity" ? { ...toolOk(data), structuredContent: data } : toolOk(data));
  } catch (error) {
    return jsonRpcResult(id, toolErr(error instanceof Error ? error.message : String(error)));
  }
}

const RPC_METHODS = {
  "notifications/initialized": () => null,
  initialize: (id) => jsonRpcResult(id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "draugh-cloudflare", version: "0.1.0" } }),
  ping: (id) => jsonRpcResult(id, {}),
  "tools/list": (id) => jsonRpcResult(id, { tools: TOOLS }),
  "tools/call": (id, params, ctx) => callTool(id, params, ctx),
  "events/poll": async (id, params, { store, caller }) => {
    requireScope(caller, "read");
    return { jsonrpc: "2.0", id, ...(await EVENTS_METHODS.get("events/poll")(params, store.eventSource, caller)) };
  },
};

function isValidRpc(payload) {
  return Boolean(payload && typeof payload === "object" && payload.jsonrpc === "2.0" && typeof payload.method === "string");
}

export async function handleMcpPayload(payload, ctx) {
  if (!isValidRpc(payload)) return jsonRpcError(payload?.id ?? null, -32600, "invalid JSON-RPC request");
  const handler = RPC_METHODS[payload.method];
  return handler ? handler(payload.id, payload.params, ctx) : jsonRpcError(payload.id, -32601, `method not found: ${payload.method}`);
}
