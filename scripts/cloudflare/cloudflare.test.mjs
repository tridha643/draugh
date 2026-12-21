import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { describe, it, onTestFinished, vi } from "vitest";
import { createWorkspaceStorage } from "./board-storage.mjs";
import { createR2AssetStore } from "./r2-assets.mjs";
import { createWorkspaceRouter } from "./router.mjs";
import { handleWorkerRequest } from "./worker-core.mjs";

import { DraughWorkspaceDO } from "./worker.mjs";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(ctx) { this.ctx = ctx; } } }));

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

  it("rejects a save whose If-Match, If-None-Match or baseVersion no longer fits the card", async () => {
    const h = makeHarness();
    try {
      const save = (content, headers = {}, fields = {}) =>
        h.req("/v1/cards/plan", { method: "PUT", headers, body: JSON.stringify({ kind: "md", content, ...fields }) });
      const missing = await save("one", { "if-match": "gone" });
      assert.equal(missing.status, 409);
      assert.deepEqual((await missing.json()).error, { code: "conflict", message: "stale baseVersion", details: { currentBaseVersion: null } });
      const { baseVersion } = await (await save("one", { "if-none-match": "*" })).json();
      const current = (await (await save("two", { "if-match": `"${baseVersion}"` })).json()).baseVersion;

      const duplicate = await save("three", { "if-none-match": "*" });
      assert.equal((await duplicate.json()).error.message, "card already exists");
      for (const stale of [
        await save("three", { "if-match": baseVersion }),
        await save("three", { "if-match": `"${current.slice(0, 8)}"${current.slice(8)}` }),
        await save("three", { "if-match": `${current.slice(0, 8)}"${current.slice(8)}"` }),
        await save("three", {}, { baseVersion: null }),
      ]) {
        assert.equal(stale.status, 409);
        assert.equal((await stale.json()).error.details.currentBaseVersion, current);
      }
      assert.equal(await (await h.req("/v1/cards/plan?raw=1")).text(), "two");
    } finally {
      h.sqlStorage.close();
    }
  });

  it("normalizes omitted retry fields and rejects changes to the title or base", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const save = (fields) => h.req("/v1/cards/plan", { method: "PUT", headers: { "idempotency-key": "plan" }, body: JSON.stringify(fields) });
    assert.equal((await save({})).status, 200);
    assert.equal((await save({ content: "" })).status, 200);
    assert.equal((await save({ title: "plan", baseVersion: null })).status, 200);
    assert.equal((await save({ title: "other" })).status, 409);
    assert.equal((await save({ baseVersion: "stale" })).status, 409);
    for (const path of ["/extra/v1/cards/plan", "/v1/cards/plan/extra"])
      assert.equal((await h.req(path, { method: "PUT", body: "{}" })).status, 404);
  });

  it("keeps a card's title when a save leaves it out", async () => {
    const h = makeHarness();
    try {
      const save = async (fields) =>
        (await h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "md", ...fields }) })).json();
      assert.equal((await save({ content: "one" })).title, "plan");
      assert.equal((await save({ content: "two", title: "Plan" })).title, "Plan");
      assert.equal((await save({ content: "three" })).title, "Plan");
    } finally {
      h.sqlStorage.close();
    }
  });

  it("writes to the board named by X-Desk-Board or boardId, not main", async () => {
    const h = makeHarness();
    try {
      await h.req("/v1/boards", { method: "POST", body: JSON.stringify({ name: "side" }) });
      const call = (args, headers = {}) =>
        h.req("/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "write_card", arguments: { kind: "md", ...args } } }),
        });
      const side = { "x-desk-board": "side" };
      await h.req("/v1/cards/header", { method: "PUT", headers: side, body: JSON.stringify({ kind: "md" }) });
      await call({ id: "board-id", boardId: "side" });
      await call({ id: "board", board: "side" });
      await call({ id: "mcp-header" }, side);
      await h.req("/v1/cards/query?board=main", { method: "PUT", headers: side, body: JSON.stringify({ kind: "md" }) });

      const cards = (board) => h.store.getBoardState(board).cards.map((card) => card.id);
      assert.deepEqual(cards("side"), ["header", "board-id", "board", "mcp-header"]);
      assert.deepEqual(cards("main"), ["query"]);
      assert.equal((await h.req("/v1/board", { headers: { "x-desk-board": "missing" } })).status, 404);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("keeps every saved revision when a card is saved after a restore or a delete", async () => {
    const h = makeHarness();
    try {
      const save = (content) => h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "md", content }) });
      const history = () =>
        h.store.cardHistory("main", "plan").map(({ rev, sha }) => [rev, h.store.cardContentAt("main", "plan", sha)]);
      await save("one");
      const rejected = await save({ oldText: "one", newText: "two" });
      assert.equal(rejected.status, 400);
      assert.deepEqual((await rejected.json()).error, {
        code: "bad_request",
        message: "Cloudflare requires the full card body as a string",
      });
      assert.equal(h.store.getBoardState("main").cards[0].content, "one");
      const targetSha = h.store.getBoardState("main").head;
      await save("two");
      await h.req("/v1/board/restore", { method: "POST", body: JSON.stringify({ targetSha }) });
      await save("three");
      await h.req("/v1/cards/plan", { method: "DELETE" });
      assert.equal((await (await save("four")).json()).rev, 4);
      assert.deepEqual(history(), [[4, "four"], [3, "three"], [2, "two"], [1, "one"]]);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("applies a browser's canvas changes and still replaces the canvas for older tabs", async () => {
    const h = makeHarness();
    try {
      const put = (body) => h.req("/v1/board/canvas", { method: "PUT", body: JSON.stringify(body) });
      const canvas = async () => {
        const board = await (await h.req("/v1/board")).json();
        return [board.ink, board.frames].map((items) => items.map((item) => item.id));
      };
      assert.equal((await put({ ink: [{ id: "bottom" }, { id: "theirs" }, { id: "gone" }], frames: [{ id: "f1" }] })).status, 200);
      await put({
        upsertShapes: [{ id: "top" }, { id: "restored" }],
        upsertFrames: [{ id: "f2" }],
        deleteShapeIds: ["gone"],
        deleteFrameIds: ["f1"],
        order: ["f2", "bottom", "restored", "top"],
      });
      assert.deepEqual(await canvas(), [["bottom", "theirs", "restored", "top"], ["f2"]]);
      assert.equal(h.store.boardHistory("main")[0].message, "update canvas");
      assert.equal((await put(null)).status, 200);
      await put({ deleteShapeIds: ["bottom"] });
      await put({ upsertShapes: [{ id: "restored" }], order: ["restored", "top"] });
      assert.deepEqual(await canvas(), [["bottom", "theirs", "restored", "top"], ["f2"]]);
      await put({ upsertShapes: [{ id: "new" }], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] });
      assert.deepEqual(await canvas(), [["bottom", "theirs", "restored", "top", "new"], ["f2"]]);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("answers a retried mark with the one it made before", async () => {
    const h = makeHarness();
    try {
      const post = async (key, text) =>
        (await h.req("/v1/marks", { method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify({ text }) })).json();
      const first = await post("local-1", "first");
      assert.deepEqual(await post("local-1", "typed since"), first);
      assert.notEqual((await post("local-2", "other")).id, first.id);
      assert.deepEqual(h.broadcasts.map(({ event }) => event.type), ["mark.created", "mark.created"]);
      assert.deepEqual(h.workspaceBroadcasts.map((change) => change.marksOnly), [true, true]);
      const fields = { tone: "blue", noteSize: { w: 120, h: 60 }, lineRange: { start: 1, end: 3 } };
      const mark = await (await h.req("/v1/marks", { method: "POST", body: JSON.stringify(fields) })).json();
      for (const [key, value] of Object.entries(fields)) assert.deepEqual(mark[key], value);
      const plain = await h.req("/v1/marks", { method: "POST", body: JSON.stringify({ tone: null }) });
      assert.equal("tone" in (await plain.json()), false);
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

      assert.equal(a1.deduplicated, false);
      const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
      h.store.touchAssetIndex(a1.name, 1);
      assert.deepEqual(await h.assets.upload(bytes, "image/png"), { ...a1, deduplicated: true });
      assert.ok(h.store.getAssetIndex(a1.name).accessed_at > 1);
      await assert.rejects(createR2AssetStore(null, h.store).upload(bytes, "image/png"), {
        status: 503, code: "unavailable", message: "R2 asset bucket is not bound",
      });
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

  it("closes only the revoked agent's sockets, even alongside sockets without an attachment", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    onTestFinished(() => {
      h.sqlStorage.close();
      vi.unstubAllGlobals();
    });
    const instance = "agent@mac";
    const { userCode, enrollmentId } = h.store.enrollAgent({ instance });
    const approval = await h.store.approveEnrollment(userCode, ["read"], "owner@cloudflare");
    assert.deepEqual(approval.scopes, ["read"]);
    const { token } = h.store.pollEnrollment(enrollmentId);
    const closed = [];
    const socket = (attachment) => ({
      serializeAttachment(value) { attachment = value; },
      deserializeAttachment: () => attachment,
      close: (...args) => closed.push([attachment, ...args]),
    });
    const sockets = [socket(null), socket({ instance: "other" })];
    vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = socket(null); });
    vi.stubGlobal("Response", class extends Response {
      constructor(body, init) {
        if (init?.status === 101) return init;
        super(body, init);
      }
    });
    const workspace = new DraughWorkspaceDO({
      storage: h.sqlStorage,
      acceptWebSocket: (ws) => sockets.push(ws),
      getWebSockets: (tag) => tag === "all" ? sockets : [],
    }, h.workerEnv);
    const req = (path, key, init) => workspace.fetch(new Request("https://draugh.test" + path, {
      ...init, headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    }));
    assert.equal((await req("/v1/ws", token)).status, 101);
    assert.equal((await req("/auth/revoke", h.ownerToken, { method: "POST", body: JSON.stringify({ instance }) })).status, 200);
    assert.deepEqual(closed, [[{ instance }, 1008, "revoked"]]);
  });

  it("honors requested scopes at the deadline and rejects expired or unknown approvals", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    const clock = vi.spyOn(Date, "now");
    onTestFinished(() => {
      clock.mockRestore();
      h.sqlStorage.close();
    });
    const a = h.store.enrollAgent({ instance: "one@mac", scopes: ["read"] });
    const b = h.store.enrollAgent({ instance: "two@mac" });
    const approve = (code) => h.store.approveEnrollment(code, [], "owner@cloudflare");
    clock.mockReturnValue(Date.parse(a.expiresAt));
    assert.deepEqual((await approve(a.userCode)).scopes, ["read"]);
    clock.mockReturnValue(Date.parse(b.expiresAt) + 1);
    for (const code of [b.userCode, undefined]) {
      await assert.rejects(approve(code), { status: 404, code: "not_found", message: "pending user code not found or expired" });
    }
    assert.equal(h.store.pollEnrollment(b.enrollmentId).status, "expired");
  });

  it("approves an agent once and never after a revoke, even when approvals overlap", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    try {
      const { userCode, enrollmentId } = h.store.enrollAgent({ instance: "claude@mac" });
      const first = h.store.approveEnrollment(userCode, null, "owner@cloudflare");
      const second = h.store.approveEnrollment(userCode, null, "owner@cloudflare");
      const results = await Promise.allSettled([first, second]);
      assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
      assert.match(results.find((r) => r.status === "rejected").reason.message, /pending user code not found/);
      const { token } = h.store.pollEnrollment(enrollmentId);
      assert.equal((await h.store.verifyGrantToken(token)).instance, "claude@mac");

      const again = h.store.enrollAgent({ instance: "claude@mac" });
      const approved = h.store.approveEnrollment(again.userCode, null, "owner@cloudflare");
      // Keep the second approval in flight until the first grant has been revoked.
      const gate = Promise.withResolvers();
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      const spy = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (...args) => {
        await gate.promise;
        return digest(...args);
      });
      onTestFinished(() => spy.mockRestore());
      const late = h.store.approveEnrollment(again.userCode, null, "owner@cloudflare");
      await approved;
      const revoke = await h.req("/auth/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instance: "claude@mac" }) });
      assert.deepEqual(await revoke.json(), { revoked: true });
      gate.resolve();
      await assert.rejects(late, /pending user code not found/);
      assert.deepEqual(h.store.listGrants(), []);
      assert.deepEqual(h.closedSockets, ["claude@mac"]);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("replays a retried fork after the source card changed", async () => {
    const h = makeHarness();
    try {
      const save = (content) => h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "md", content }) });
      const fork = (fields = {}) =>
        h.req("/v1/cards/plan/fork", { method: "POST", headers: { "idempotency-key": "k" }, body: JSON.stringify(fields) });
      await save("one");
      const first = await (await fork()).json();
      await save("two");
      const retried = await fork();
      assert.equal(retried.status, 201);
      assert.deepEqual(await retried.json(), first);
      assert.equal(h.store.getCard("main", first.id).content, "one");
      assert.equal(h.store.cardHistory("main", first.id).length, 1);
      for (const different of [{ title: "Other" }, { content: "other" }, { kind: "html" }, { id: "other" }]) {
        assert.equal((await fork(different)).status, 409);
      }
    } finally {
      h.sqlStorage.close();
    }
  });

  describe("overlapping uploads when only one file fits", () => {
    function makeUploads() {
      const h = makeHarness({ budgetBytes: 10 });
      onTestFinished(() => h.sqlStorage.close());
      // R2 calls leave the Durable Object, so another request can run before each one lands.
      for (const method of ["put", "delete"]) {
        const act = h.bucket[method];
        h.bucket[method] = async (...args) => {
          await new Promise(setImmediate);
          return act(...args);
        };
      }
      const upload = (byte) =>
        h.req("/v1/assets", { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array(6).fill(byte) });
      const url = async (response) => (await (await response).json()).url;
      return { h, upload, url };
    }

    it("stays within the budget", async () => {
      const { h, upload, url } = makeUploads();
      const [, second] = await Promise.all([upload(1), upload(2)]);
      assert.deepEqual([...h.bucket.map.keys()].map((name) => `/a/${name}`), [await url(second)]);
    });

    it("serves a file that another upload was evicting", async () => {
      const { h, upload, url } = makeUploads();
      await upload(1);
      const [, again] = await Promise.all([upload(2), upload(1)]);
      assert.equal((await h.req(await url(again))).status, 200);
    });

    it("carries on after one fails", async () => {
      const { h, upload, url } = makeUploads();
      const { put } = h.bucket;
      h.bucket.put = async () => {
        h.bucket.put = put;
        throw new Error("R2 is down");
      };
      const [failed, next] = await Promise.all([upload(1), upload(2)]);
      assert.equal(failed.status, 500);
      assert.equal((await h.req(await url(next))).status, 200);
    });
  });

  it("delivers a mark once when agents reply to it, and again when a human edits it", async () => {
    const h = makeHarness();
    try {
      const human = { kind: "human", instance: "owner@cloudflare" };
      const replier = { kind: "agent", instance: "claude@mac" };
      const reader = { kind: "agent", instance: "codex@mac" };
      const delivered = async (caller) => (await h.store.putCard("main", "plan", {}, caller)).view.userFeedback.map(({ id }) => id);
      h.store.createMark("main", { text: "first" }, human);
      h.store.createMark("main", { text: "second" }, human);

      h.store.createMark("main", { text: "agent note" }, reader);
      h.store.createMark("main", { text: "done" }, human);
      h.store.resolveMark("main", "m4", human);
      h.sqlStorage.sql.exec("UPDATE boards SET state = json_remove(state, '$.marks[1].replies')");
      assert.deepEqual(await delivered(replier), ["m1", "m2"]);
      h.store.replyMark("main", "m1", { status: "working" }, replier);
      assert.deepEqual(await delivered(replier), []);
      assert.deepEqual(await delivered(reader), ["m1", "m2"]);
      h.store.replyMark("main", "m1", { status: "addressed" }, replier);
      assert.deepEqual(await delivered(reader), []);

      h.store.updateMark("main", "m1", { text: "changed" }, human);
      assert.deepEqual(await delivered(reader), ["m1"]);
      assert.deepEqual(await delivered(replier), []);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("never gives a new mark an id that an earlier one had before a restore", async () => {
    const h = makeHarness();
    try {
      const human = { kind: "human", instance: "owner@cloudflare" };
      const draw = () => h.store.createMark("main", { text: "note" }, human);
      const { state } = draw();
      const newer = [draw(), draw()].at(-1).state.head;
      // A board saved before markCounter existed has only its marks to count from.
      h.sqlStorage.sql.exec("UPDATE boards SET state = json_remove(state, '$.markCounter')");
      assert.equal(h.store.restoreBoard("main", state.head, human).state.marks.length, 1);
      assert.equal(draw().value.id, "m4");
      h.store.restoreBoard("main", newer, human);
      assert.equal(draw().value.id, "m5");
      h.sqlStorage.sql.exec("UPDATE boards SET state = json_set(state, '$.marks[0].id', 'old-m90', '$.marks[1].id', 'm80-old')");
      assert.equal(draw().value.id, "m6");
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

      assert.throws(() => h.store.setHumanCanvas("main", {}), {
        status: 403, code: "forbidden", message: "human owner access required",
      });
      assert.equal((await agent("POST", "/auth/revoke", { instance: "claude@mac" })).status, 403);
      for (const path of [`/v1/projects/${project.id}`, `/v1/boards/${board.id}`]) {
        for (const invalid of ["/prefix" + path, path + "/suffix"])
          assert.equal((await send("DELETE", invalid)).status, 404);
      }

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
      assert.throws(() => h.store.resolveMark("main", "m2", { kind: "agent", instance: "other@mac" }), {
        status: 403, code: "forbidden",
      });
      assert.equal((await agent("PATCH", "/v1/marks/m2", { text: "All done" })).status, 200);
      assert.equal((await agent("POST", "/v1/marks/m2/resolve")).status, 200);
      h.workspaceBroadcasts.length = 0;
      for (const [method, path, body] of refused.toReversed()) {
        assert.equal((await send(method, path, body)).status, 200, `owner ${method} ${path}`);
      }
      assert.deepEqual(h.workspaceBroadcasts.slice(-2).map((c) => [c.boardId, c.marksOnly]), [[board.id, false], [null, false]]);
    } finally {
      h.sqlStorage.close();
    }
  });
});
