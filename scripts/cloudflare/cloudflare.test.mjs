import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createWorkspaceStorage } from "./board-storage.mjs";
import { createR2AssetStore } from "./r2-assets.mjs";
import { createWorkspaceRouter } from "./router.mjs";
import { handleWorkerRequest } from "./worker-core.mjs";

function makeMemorySqlStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(query, ...values) {
        const stmt = db.prepare(query);
        return stmt.columns().length ? stmt.all(...values) : (stmt.run(...values), []);
      },
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}

function makeFakeR2Bucket() {
  const map = new Map();
  return {
    map,
    async put(key, value, opts = {}) {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(await new Response(value).arrayBuffer());
      map.set(key, { bytes, size: bytes.byteLength, httpMetadata: opts.httpMetadata ?? {}, httpEtag: `"${key}"` });
    },
    async head(key) {
      const entry = map.get(key);
      return entry ? { size: entry.size, httpEtag: entry.httpEtag, httpMetadata: entry.httpMetadata } : null;
    },
    async get(key, opts = {}) {
      const entry = map.get(key);
      if (!entry) return null;
      let slice = entry.bytes;
      if (opts?.range) {
        const { offset = 0, length = entry.size - offset } = opts.range;
        slice = entry.bytes.subarray(offset, offset + length);
      }
      return { body: slice, size: entry.size, httpEtag: entry.httpEtag, httpMetadata: entry.httpMetadata };
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

function makeHarness({ ownerToken = "secret-owner-token", publicRead = "off", allowEnrollment = "false", budgetBytes = 1024 * 1024 } = {}) {
  const sqlStorage = makeMemorySqlStorage();
  const store = createWorkspaceStorage(sqlStorage);
  const bucket = makeFakeR2Bucket();
  const assets = createR2AssetStore(bucket, store, budgetBytes);
  const broadcasts = [];
  const workspaceBroadcasts = [];
  const closedSockets = [];
  const env = { DRAUGH_OWNER_TOKEN: ownerToken, DESK_PUBLIC_READ: publicRead, CF_ALLOW_ENROLLMENT: allowEnrollment };
  const router = createWorkspaceRouter({
    store,
    assets,
    env,
    broadcast: (boardId, event) => broadcasts.push({ boardId, event }),
    broadcastWorkspace: (caller, boardId, marksOnly) => workspaceBroadcasts.push({ caller, boardId, marksOnly }),
    closeSockets: (instance) => closedSockets.push(instance),
  });
  const workerEnv = {
    ...env,
    DRAUGH_WORKSPACE: { idFromName: (n) => n, get: () => ({ fetch: router }) },
    ASSETS: {
      fetch: async () => new Response("<!doctype html><html><head></head><body>app</body></html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
    },
  };
  const authHeaders = { authorization: `Bearer ${ownerToken}` };
  const req = (path, init = {}) =>
    router(new Request(`https://draugh.example.workers.dev${path}`, { ...init, headers: { ...authHeaders, ...(init.headers ?? {}) } }));
  return { sqlStorage, store, bucket, assets, broadcasts, workspaceBroadcasts, closedSockets, router, workerEnv, req, ownerToken };
}

describe("Cloudflare Draugh worker, DO storage, R2 assets, sandbox, and MCP", () => {
  it("restricts UI, API, and enrollment strictly to the owner by default and exchanges ?key= for an HttpOnly cookie", async () => {
    const h = makeHarness();
    try {
      const anonUi = await handleWorkerRequest(new Request("https://draugh.example.workers.dev/"), h.workerEnv);
      assert.equal(anonUi.status, 401);
      assert.equal(anonUi.headers.get("x-robots-tag"), "noindex, nofollow");

      const anonApi = await handleWorkerRequest(new Request("https://draugh.example.workers.dev/v1/board"), h.workerEnv);
      assert.equal(anonApi.status, 401);

      const anonEnroll = await handleWorkerRequest(
        new Request("https://draugh.example.workers.dev/auth/enroll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ instance: "stranger@net" }),
        }),
        h.workerEnv,
      );
      assert.equal(anonEnroll.status, 401);

      const badKey = await handleWorkerRequest(new Request("https://draugh.example.workers.dev/?key=wrong"), h.workerEnv);
      assert.equal(badKey.status, 401);

      const login = await handleWorkerRequest(new Request(`https://draugh.example.workers.dev/?key=${h.ownerToken}`), h.workerEnv);
      assert.equal(login.status, 302);
      assert.equal(login.headers.get("location"), "/");
      const cookie = login.headers.get("set-cookie");
      assert.ok(cookie.includes("HttpOnly"));
      assert.ok(cookie.includes("Secure"));
      assert.ok(cookie.includes("SameSite=Lax"));

      const authedUi = await handleWorkerRequest(
        new Request("https://draugh.example.workers.dev/", { headers: { cookie: cookie.split(";")[0] } }),
        h.workerEnv,
      );
      assert.equal(authedUi.status, 200);
      const html = await authedUi.text();
      assert.ok(html.includes('__DRAUGH_LIVE_TRANSPORT__="ws"'));
      assert.ok(html.includes("__DRAUGH_SANDBOX_ORIGIN__=location.origin"));

      const authedHealth = await handleWorkerRequest(
        new Request("https://draugh.example.workers.dev/health", { headers: { cookie: cookie.split(";")[0] } }),
        h.workerEnv,
      );
      assert.equal(authedHealth.status, 200);
      assert.equal((await authedHealth.json()).storage, "cloudflare-do-sqlite+r2");
    } finally {
      h.sqlStorage.close();
    }
  });

  it("supports card CRUD, optimistic concurrency, history, revert, fork, and signed sandbox render tokens", async () => {
    const h = makeHarness();
    try {
      const put1 = await h.req("/v1/cards/hero", {
        method: "PUT",
        headers: { "content-type": "application/json", "idempotency-key": "k1" },
        body: JSON.stringify({ kind: "html", title: "Hero v1", content: "<main>v1</main>" }),
      });
      assert.equal(put1.status, 200);
      const v1 = await put1.json();
      assert.equal(v1.rev, 1);

      const stale = await h.req("/v1/cards/hero", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "html", title: "Hero bad", content: "<main>bad</main>", baseVersion: "0".repeat(64) }),
      });
      assert.equal(stale.status, 409);

      const put2 = await h.req("/v1/cards/hero", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "html", title: "Hero v2", content: "<main>v2</main>", baseVersion: v1.baseVersion }),
      });
      assert.equal(put2.status, 200);
      assert.equal((await put2.json()).rev, 2);

      const snap = await (await h.req("/v1/board")).json();
      const cardUrl = new URL(snap.cards[0].url);
      assert.equal(cardUrl.pathname, "/s/hero");
      assert.ok(cardUrl.searchParams.get("rt"));

      assert.equal((await h.router(new Request("https://draugh.example.workers.dev/s/hero"))).status, 401);
      const withRt = await h.router(new Request(cardUrl.toString()));
      assert.equal(withRt.status, 200);
      const html = await withRt.text();
      assert.ok(html.includes("<main>v2</main>"));
      assert.ok(html.includes("desk:size"));

      const hist = await (await h.req("/v1/cards/hero/history")).json();
      const v1Sha = hist.revisions.find((r) => r.rev === 1).sha;
      const reverted = await (
        await h.req("/v1/cards/revert", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cardId: "hero", targetSha: v1Sha }),
        })
      ).json();
      assert.equal(reverted.rev, 3);
      assert.equal(await (await h.req("/v1/cards/hero?raw=1")).text(), "<main>v1</main>");

      const forked = await (
        await h.req("/v1/cards/hero/fork", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "hero-b", title: "Hero B" }),
        })
      ).json();
      assert.equal(forked.id, "hero-b");
      const snapAfterFork = await (await h.req("/v1/board")).json();
      assert.equal(snapAfterFork.edges.length, 1);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("enforces R2 free-tier budget with LRU eviction and serves HTTP byte ranges", async () => {
    const h = makeHarness({ budgetBytes: 10 });
    try {
      const up1 = await h.req("/v1/assets", { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array([1, 2, 3, 4, 5, 6]) });
      assert.equal(up1.status, 201);
      const a1 = await up1.json();
      assert.equal(h.bucket.map.size, 1);

      const partial = await h.req(a1.url, { headers: { range: "bytes=1-3" } });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get("content-range"), "bytes 1-3/6");
      assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), new Uint8Array([2, 3, 4]));

      const up2 = await h.req("/v1/assets", { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array([9, 8, 7, 6, 5, 4]) });
      assert.equal(up2.status, 201);
      assert.equal(h.bucket.map.size, 1);
      assert.equal((await h.req(a1.url)).status, 404);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("approves an agent once and never after a revoke, even when approvals overlap", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    try {
      const { userCode, enrollmentId } = h.store.enrollAgent({ instance: "claude@mac" });
      const first = h.store.approveEnrollment(userCode, null, "owner@cloudflare");
      const second = h.store.approveEnrollment(userCode, null, "owner@cloudflare");
      await first;
      const { token } = h.store.pollEnrollment(enrollmentId);
      await assert.rejects(second, /pending user code not found/);
      assert.equal((await h.store.verifyGrantToken(token)).instance, "claude@mac");

      const again = h.store.enrollAgent({ instance: "claude@mac" });
      const approved = h.store.approveEnrollment(again.userCode, null, "owner@cloudflare");
      const late = h.store.approveEnrollment(again.userCode, null, "owner@cloudflare");
      await approved;
      const revoke = await h.req("/auth/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instance: "claude@mac" }) });
      assert.deepEqual(await revoke.json(), { revoked: true });
      await assert.rejects(late, /pending user code not found/);
      assert.deepEqual(h.store.listGrants(), []);
      assert.deepEqual(h.closedSockets, ["claude@mac"]);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("supports opt-in agent enrollment, marks, delivered-once feedback, and MCP tools/call", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    try {
      const ticket = await (
        await h.router(
          new Request("https://draugh.example.workers.dev/auth/enroll", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ instance: "claude@mac", scopes: ["read", "write"] }),
          }),
        )
      ).json();
      assert.equal(
        (await h.req("/auth/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userCode: ticket.userCode }) })).status,
        200,
      );
      const claim1 = await (await h.router(new Request(`https://draugh.example.workers.dev/auth/enroll/${ticket.enrollmentId}`))).json();
      assert.equal(claim1.status, "approved");
      assert.equal((await (await h.router(new Request(`https://draugh.example.workers.dev/auth/enroll/${ticket.enrollmentId}`))).json()).status, "claimed");

      assert.equal((await h.req("/v1/marks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Tighten copy" }) })).status, 201);

      const mcpWrite = await h.router(
        new Request("https://draugh.example.workers.dev/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${claim1.token}` },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "write_card", arguments: { id: "plan", kind: "md", title: "Plan", content: "# Plan\n\n- ship it" } },
          }),
        }),
      );
      assert.equal(mcpWrite.status, 200);
      const parsed = JSON.parse((await mcpWrite.json()).result.content[0].text);
      assert.equal(parsed.id, "plan");
      assert.equal(parsed.userFeedback.length, 1);
      assert.equal(parsed.userFeedback[0].text, "Tighten copy");
    } finally {
      h.sqlStorage.close();
    }
  });

  it("lets agents change only their own notes and refuses the owner's actions", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    try {
      const ticket = h.store.enrollAgent({ instance: "claude@mac" });
      await h.store.approveEnrollment(ticket.userCode, null, "owner@cloudflare");
      const { token } = h.store.pollEnrollment(ticket.enrollmentId);
      const send = (method, path, body, headers) =>
        h.req(path, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const agent = (method, path, body) => send(method, path, body, { authorization: `Bearer ${token}` });
      const tool = async (name, args) =>
        (await (await agent("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json()).result;

      await send("PUT", "/v1/cards/plan", { kind: "md", title: "Plan", content: "# Plan" });
      await send("POST", "/v1/marks", { text: "Tighten copy" });
      const project = await (await send("POST", "/v1/projects", { name: "Side" })).json();
      const board = await (await send("POST", "/v1/boards", { projectId: project.id, name: "Notes" })).json();
      const before = h.store.getBoardState("main");
      const { sha: targetSha } = h.store.boardHistory("main").at(-1);

      const refused = [
        ["DELETE", `/v1/projects/${project.id}`],
        ["DELETE", `/v1/boards/${board.id}`],
        ["DELETE", "/v1/cards/plan"],
        ["PUT", "/v1/palette", { palette: "light" }],
        ["PUT", "/v1/board/palette", { palette: "light" }],
        ["PUT", "/v1/board/canvas", { ink: [], frames: [] }],
        ["POST", "/v1/board/restore", { targetSha }],
        ["POST", "/v1/feedback/submit", {}],
        ["PATCH", "/v1/marks/m1", { text: "Ship it" }],
        ["POST", "/v1/marks/m1/resolve"],
      ];
      for (const [method, path, body] of refused) assert.equal((await agent(method, path, body)).status, 403, `${method} ${path}`);
      const refusedTools = [
        ["delete_card", { id: "plan" }],
        ["restore_board", { targetSha }],
        ["set_palette", { palette: "light" }],
        ["update_note", { id: "m1", text: "Ship it" }],
        ["resolve_note", { id: "m1" }],
      ];
      for (const [name, args] of refusedTools) assert.equal((await tool(name, args)).isError, true, name);
      assert.deepEqual(h.store.getBoardState("main"), before);
      assert.equal(h.store.workspaceView().boards.length, 2);

      assert.equal((await tool("create_note", { text: "Done" })).isError, undefined);
      assert.equal((await agent("PATCH", "/v1/marks/m2", { text: "All done" })).status, 200);
      assert.equal((await agent("POST", "/v1/marks/m2/resolve")).status, 200);
      for (const [method, path, body] of refused.toReversed()) assert.equal((await send(method, path, body)).status, 200, `owner ${method} ${path}`);
    } finally {
      h.sqlStorage.close();
    }
  });
});
