// Cloudflare Worker entrypoint exporting the SQLite-backed DraughWorkspaceDO and fetch handler.

import { DurableObject } from "cloudflare:workers";
import { createWorkspaceStorage } from "./board-storage.mjs";
import { createR2AssetStore } from "./r2-assets.mjs";
import { createWorkspaceRouter } from "./router.mjs";
import { handleWorkerRequest } from "./worker-core.mjs";

const boardTag = (boardId) => `board:${boardId}`;

function sendSafe(ws, payload) {
  try {
    ws.send(payload);
  } catch {
    // Socket closed; Durable Object cleans up automatically
  }
}

export class DraughWorkspaceDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const store = createWorkspaceStorage(ctx.storage);
    const assets = createR2AssetStore(env.ASSETS_BUCKET, store, env.CF_ASSET_BUDGET_BYTES);
    this.router = createWorkspaceRouter({
      store,
      assets,
      env,
      broadcast: (boardId, event) => {
        const payload = JSON.stringify(event);
        for (const ws of this.ctx.getWebSockets(boardTag(boardId))) sendSafe(ws, payload);
      },
      broadcastWorkspace: (caller, boardId, marksOnly) => {
        const payload = JSON.stringify({ seq: 0, type: "workspace.updated", at: new Date().toISOString(), instance: caller.instance, authorKind: caller.kind, boardId, cardId: null, markId: null, marksOnly: Boolean(marksOnly) });
        for (const ws of this.ctx.getWebSockets("all")) sendSafe(ws, payload);
      },
      acceptWebSocket: (boardId, instance, replayEvents) => {
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        this.ctx.acceptWebSocket(server, [boardTag(boardId), "all"]);
        server.serializeAttachment({ instance });
        for (const ev of replayEvents) sendSafe(server, JSON.stringify(ev));
        return new Response(null, { status: 101, webSocket: client });
      },
      closeSockets: (instance) => {
        for (const ws of this.ctx.getWebSockets("all")) {
          if (ws.deserializeAttachment()?.instance === instance) ws.close(1008, "revoked");
        }
      },
      getSocketCount: () => this.ctx.getWebSockets().length,
    });
  }

  fetch(request) {
    return this.router(request);
  }

  webSocketMessage(ws, message) {
    if (message === "ping") sendSafe(ws, "pong");
  }

  webSocketClose(ws, code, reason) {
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
  }
}

export default {
  fetch: handleWorkerRequest,
};
