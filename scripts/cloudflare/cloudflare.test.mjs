import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { describe, it, onTestFinished, vi } from "vitest";
import { followReviews } from "../../src/adapters/mcp/follow-reviews.ts";
import { sandboxCsp } from "../../src/adapters/http/sandbox-csp.ts";
import { createWorkspaceStorage } from "./board-storage.mjs";
import { handleMcpPayload } from "./mcp.mjs";
import { createR2AssetStore } from "./r2-assets.mjs";
import { renderSandboxHtml } from "./sandbox.mjs";
import { createWorkspaceRouter } from "./router.mjs";
import { handleWorkerRequest } from "./worker-core.mjs";
import { kitAssets } from "../../src/adapters/card-render/kit-assets.ts";
import { paletteCss } from "../../src/adapters/card-render/palette-tokens.ts";
import { ARROW_DEFS, HTML_KIT_CSS } from "../../src/adapters/card-render/surface-kit.ts";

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

function makeHarness({ ownerToken = "secret-owner-token", publicRead = "off", allowEnrollment = "false", oauthSecret, budgetBytes = 1024 * 1024 } = {}) {
  const sqlStorage = makeMemorySqlStorage();
  const store = createWorkspaceStorage(sqlStorage);
  const bucket = makeFakeR2Bucket();
  const assets = createR2AssetStore(bucket, store, budgetBytes);
  const broadcasts = [];
  const workspaceBroadcasts = [];
  const closedSockets = [];
  const env = { DRAUGH_OWNER_TOKEN: ownerToken, DESK_PUBLIC_READ: publicRead, CF_ALLOW_ENROLLMENT: allowEnrollment, DESK_OAUTH_SECRET: oauthSecret };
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

async function failure(reply, status, code, message) {
  const res = await reply;
  assert.deepEqual([res.status, await res.json()], [status, { error: { code, message } }]);
}

const deviceRequest = (name, requestedScopes = ["read"]) => ({ name, label: "mac", host: "mac.local", requestedScopes });

async function enrollment(h, name, args) {
  return handleWorkerRequest(new Request("https://draugh.example.workers.dev/mcp/enroll", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), h.workerEnv);
}

async function enrollmentData(h, name, args) {
  const res = await enrollment(h, name, args);
  assert.equal(res.status, 200);
  const { result } = await res.json();
  assert.doesNotMatch(JSON.stringify(result.content), /token|enrollmentId/);
  return { ...result.structuredContent, ...result._meta };
}

describe("Cloudflare Draugh worker, DO storage, R2 assets, sandbox, and MCP", () => {
  it("restricts UI, API, and enrollment strictly to the owner by default and exchanges ?key= for an HttpOnly cookie", async () => {
    const h = makeHarness();
    try {
      const anonApi = await handleWorkerRequest(new Request("https://draugh.example.workers.dev/v1/board"), h.workerEnv);
      assert.equal(anonApi.status, 401);

      const anonEnroll = await handleWorkerRequest(
        new Request("https://draugh.example.workers.dev/mcp/enroll", {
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

  it("returns to the approval link after owner sign-in", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const origin = "https://draugh.example.workers.dev";
    const page = "/login?code=TEST-1234";
    const send = (path, init) => handleWorkerRequest(new Request(origin + path, init), h.workerEnv);
    assert.match(await (await send(page)).text(), /Board owner key/);
    const signIn = await send(page, { method: "POST", headers: { origin }, body: new URLSearchParams({ key: h.ownerToken }) });
    assert.equal(signIn.headers.get("location"), page);
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    assert.match(await (await send(page, { headers: { cookie } })).text(), /draugh-login/);
    const me = await send("/auth/me", { headers: { cookie } });
    assert.equal((await me.json()).provider, "cloudflare");
    const forged = await send("/auth/deny", { method: "POST", headers: { cookie, origin: "https://other.example" } });
    assert.equal(forged.status, 403);
  });

  it("provisions Vault directly with enrollment off and blocks MCP, legacy invites and token reuse", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const post = (path, data, headers) => h.req(path, {method:"POST", body:JSON.stringify(data), headers});
    const request = {instance:"instinct@phone", apiOnly:true};
    for (const path of ["/auth/invite", "/auth/connect", "/auth/enroll"]) assert.equal((await post(path, request)).status, 404);
    const pending = h.store.enrollAgent({name:"instinct",label:"phone",host:"phone",requestedScopes:["read"]});
    const grant = await (await post("/auth/grants", request)).json();
    assert.equal((await h.store.pollEnrollment(pending.enrollmentId)).status, "denied");
    assert.equal((await post("/auth/approve", {userCode:pending.userCode,scopes:["read"]})).status, 404);
    const headers = {authorization:"Bearer "+grant.token};
    assert.deepEqual(grant.scopes, ["read"]);
    assert.equal(grant.apiOnly, true);
    assert.deepEqual(h.store.pending(), []);
    assert.equal((await h.req("/v1/board", {headers})).status, 200);
    assert.equal((await post("/mcp", {jsonrpc:"2.0",method:"tools/list",id:1},headers)).status, 403);
    assert.equal((await post("/auth/grants", request, headers)).status, 403);
    const next = await (await post("/auth/grants", {...request, replace:grant.approvedAt, edit:true})).json();
    assert.deepEqual(next.scopes, ["read","edit"]);
    assert.equal((await h.req("/auth/me",{headers})).status, 401);
    assert.equal((await post("/auth/revoke", request)).status, 200);
    assert.equal(await h.store.verifyGrantToken(next.token), null);
  });

  it.each([
    "https://connector.example/callback",
    "http://localhost:8787/callback",
  ])("gates MCP OAuth on its own secret, rejects stale consent and confines tokens to MCP for %s", async (redirect_uri) => {
    const off = makeHarness({allowEnrollment:"true"});
    const h = makeHarness({oauthSecret:"s".repeat(32)});
    assert.throws(() => makeHarness({oauthSecret:"short"}), /32 or more/);
    onTestFinished(() => { h.sqlStorage.close(); off.sqlStorage.close(); });
    const origin="https://draugh.example.workers.dev";
    const resource=origin+"/mcp";
    const post=(path,body,headers={})=>handleWorkerRequest(new Request(origin+path,{
      method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(body)
    }),h.workerEnv);
    const owner={authorization:"Bearer "+h.ownerToken};
    const meta="/.well-known/oauth-protected-resource/mcp";
    const missing=await post("/mcp",{});
    assert.equal(missing.headers.get("www-authenticate"),'Bearer resource_metadata="'+origin+meta+'"');
    assert.equal((await handleWorkerRequest(new Request(origin+meta),off.workerEnv)).status,401);
    assert.equal((await (await handleWorkerRequest(new Request(origin+meta),h.workerEnv)).json()).resource,resource);
    const {client_id}=await(await post("/oauth/register",{client_name:"Grok Bot",redirect_uris:[redirect_uri]})).json();
    const code_verifier="q".repeat(45);
    const params=new URLSearchParams({response_type:"code",client_id,resource,redirect_uri,code_challenge_method:"S256",code_challenge:createHash("sha256").update(code_verifier).digest("base64url")});
    const consent=await handleWorkerRequest(new Request(origin+"/oauth/authorize?"+params),h.workerEnv);
    const request=new URL(consent.headers.get("location")).searchParams.get("oauth");
    const instance="grok@reader";
    const decision={action:"approve",request,instance,scopes:["read"]};
    assert.equal((await post("/auth/oauth",decision)).status,401);
    assert.equal((await post("/auth/oauth",decision,{...owner,origin:"https://other.example"})).status,403);
    const now=Date.now();
    const clock=vi.spyOn(Date,"now").mockReturnValue(now+601000);
    try {assert.equal((await post("/auth/oauth",decision,owner)).status,400);} finally {clock.mockRestore();}
    const grant=await post("/auth/oauth",decision,owner);
    const callback=new URL((await grant.json()).redirect);
    assert.equal(h.store.pending().length,0);
    assert.deepEqual(h.store.listGrants(),[]);
    for (const path of ["/oauth/register","/mcp/enroll"]) {
      const big=await handleWorkerRequest(new Request(origin+path,{method:"POST",headers:{"content-type":"application/json"},body:"x".repeat(16385)}),{...h.workerEnv});
      assert.equal(big.status,path==="/oauth/register"?413:401);
    }
    const bigDelete=await handleWorkerRequest(new Request(origin+"/.well-known/oauth-authorization-server",{method:"DELETE",body:"x".repeat(16385)}),{...h.workerEnv});
    assert.equal(bigDelete.status,405);
    const code=callback.searchParams.get("code");
    const exchange=()=>handleWorkerRequest(new Request(origin+"/oauth/token",{
      method:"POST",body:new URLSearchParams({code,client_id,grant_type:"authorization_code",redirect_uri,resource,code_verifier})
    }),h.workerEnv);
    assert.deepEqual(h.closedSockets,[]);
    const token=await exchange();
    assert.deepEqual(h.closedSockets,[instance]);
    assert.equal(token.headers.get("cache-control"),"no-store");
    assert.equal((await exchange()).status,400);
    const {access_token}=await token.json();
    const headers={authorization:"Bearer "+access_token};
    const rpc={jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_identity",arguments:{}}};
    const reply=await(await post("/mcp",rpc,headers)).json();
    assert.deepEqual(reply.result.structuredContent,{instance,kind:"agent",scopes:["read"]});
    assert.equal((await h.req("/v1/board",{headers})).status,401);
    assert.equal((await h.req("/auth/me",{headers})).status,401);
    assert.equal((await h.req("/internal/verify-token",{method:"POST",body:JSON.stringify({token:access_token})})).status,401);
    assert.equal((await post("/auth/oauth",decision,owner)).status,409);
    const {approvedAt:replace}=h.store.listGrants()[0];
    assert.equal((await post("/auth/oauth",{...decision,replace},owner)).status,200);
    assert.equal((await post("/mcp",rpc,headers)).status,200);
    await post("/auth/revoke",{instance},owner);
    assert.equal((await post("/mcp",rpc,headers)).status,401);
  });

  it("keeps Grok MCP identities separate even with the same conversation metadata", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const grant = (instance, edit) => h.store.issueGrant({instance,edit}, "owner@cloudflare");
    const first = await grant("grok@review",false);
    const second = await grant("grok@editor",true);
    const who = (token) => h.req("/mcp", {
      method:"POST", headers: {authorization:"Bearer "+token,"content-type":"application/json"},
      body: JSON.stringify({id:1,jsonrpc:"2.0",method:"tools/call",params:{
        name:"get_identity",arguments:{},_meta:{"gen_ai.conversation.id":"shared",instance:"other@bot"}
      }}),
    });
    for(const {instance,token,scopes} of [first,second]){
      const {result} = await (await who(token)).json();
      assert.deepEqual(result.structuredContent, {instance,kind:"agent",scopes});
      assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    }
    h.store.revokeGrant(first.instance);
    assert.equal((await who(first.token)).status,401);
    assert.equal((await who(second.token)).status,200);
  });

  it("issues independent named tokens with device enrollment disabled", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const post = (data, headers) => h.req("/auth/grants", { method: "POST", body: JSON.stringify(data), headers });
    const bearer = (grant) => ({ authorization: "Bearer " + grant.token });
    const me = (grant) => h.req("/auth/me", { headers: bearer(grant) });
    const req = { instance: "codex@laptop", write: false };
    assert.equal((await post({ ...req, instance: "invalid" })).status, 400);
    assert.equal((await post({ ...req, instance: "owner@cloudflare" })).status, 409);
    const response = await post(req);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const first = await response.json();
    assert.equal((await post(req)).status, 409);
    assert.equal((await post(req, bearer(first))).status, 403);
    const other = await (await post({ instance: "pi@tablet", write: false })).json();
    assert.deepEqual(await (await me(other)).json(), { kind: "agent", instance: "pi@tablet", scopes: ["read"], provider: "token" });
    const second = await (await post({ ...req, write: true, replace: first.approvedAt })).json();
    assert.equal((await me(first)).status, 401);
    assert.deepEqual(await (await me(second)).json(), { kind: "agent", instance: req.instance, scopes: ["read", "write"], provider: "token" });
    assert.ok(!(await (await h.req("/auth/grants")).text()).includes(second.token));
    const put = (agent) => h.req("/v1/cards/notes", {
      method: "PUT", headers: bearer(agent), body: JSON.stringify({ kind: "md", title: "Notes", content: "# Test", baseVersion: null }),
    });
    assert.equal((await put(other)).status, 403);
    assert.equal((await put(second)).status, 200);
    assert.equal(h.store.cardHistory("main", "notes")[0].author, req.instance);
    await h.req("/auth/revoke", { method: "POST", body: JSON.stringify({ instance: req.instance }) });
    assert.equal((await me(second)).status, 401);
    assert.equal((await me(other)).status, 200);
  });

  it("checks creation and revision independently for HTTP and MCP at commit time", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const grant = async (instance, permissions) => {
      const response = await h.req("/auth/grants", { method: "POST", body: JSON.stringify({ instance, ...permissions }) });
      const {token} = await response.json();
      return {authorization: "Bearer " + token};
    };
    const writer = await grant("writer@test", {write:true});
    const editor = await grant("editor@test", {edit:true});
    const put = (id, headers, baseVersion) => h.req("/v1/cards/" + id, {
      method: "PUT", headers, body: JSON.stringify({kind: "md", content: "# Test", baseVersion}),
    });
    assert.equal((await put("notes", editor, null)).status, 403);
    const created = await put("notes", writer, null);
    assert.equal(created.status, 200);
    const {baseVersion} = await created.json();
    assert.match(baseVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal((await put("notes", editor, baseVersion.slice(7))).status, 200);
    assert.equal((await put("notes", writer, baseVersion)).status, 403);
    assert.equal((await put("notes", writer, undefined)).status, 403);
    assert.equal((await put("notes", editor, baseVersion)).status, 200);
    const call = async (headers, id) => (await (await h.req("/mcp", {
      method: "POST", headers, body: JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",
        params:{name:"write_card",arguments:{id,kind:"md",content:"MCP"}}}),
    })).json()).result;
    assert.equal((await call(writer,"notes")).isError,true);
    assert.equal((await call(editor,"new")).isError,true);
    assert.equal((await call(editor,"notes")).isError,undefined);
    assert.equal(h.store.getCard("main","notes").content, "MCP");
    const trace = (headers, source) => h.req("/v1/trace", {
      method: "POST", headers, body: JSON.stringify({steps: [{kind:"tool",title:"CLI"}],source}),
    });
    assert.equal((await trace(writer)).status, 200);
    assert.equal((await trace(editor, "session")).status, 200);
    assert.equal((await (await h.req("/v1/trace")).json()).steps.length, 2);
  });

  it("uses MCP enrollment, hides the claim ID and limits approvals to requested scopes", async () => {
    const h = makeHarness({ allowEnrollment: "true", publicRead: "full" });
    onTestFinished(() => h.sqlStorage.close());
    const origin = "https://draugh.example.workers.dev";
    const send = (path, body, headers) => h.router(new Request(origin + path, {
      method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, headers,
    }));
    const owner = { cookie: "draugh_key=" + h.ownerToken };
    const device = deviceRequest("bot");
    assert.equal((await send("/auth/me")).status, 401);
    assert.equal((await send("/auth/pending")).status, 401);
    const invalid = await enrollment(h,"request_access",{...device,requestedScopes:["admin"]});
    assert.equal((await invalid.json()).error.code,-32602);
    const first = await enrollmentData(h,"request_access",device);
    assert.equal(first.approveUrl, origin + "/login?code=" + first.userCode);
    assert.equal((await enrollment(h,"request_access",device)).status, 409);
    assert.deepEqual(await (await send("/auth/pending", null, owner)).json(), { pending: [{
      instance: "bot@mac", userCode: first.userCode, host: device.host, requestedScopes: ["read"], expiresAt: first.expiresAt,
    }] });
    const deny = () => send("/auth/deny", { userCode: first.userCode }, owner);
    assert.deepEqual(await (await deny()).json(), { denied: true });
    assert.deepEqual(await (await deny()).json(), { denied: false });
    assert.deepEqual(await enrollmentData(h,"claim_access",{enrollmentId:first.enrollmentId}), { status: "denied" });
    const { userCode, enrollmentId } = await enrollmentData(h,"request_access",device);
    assert.equal((await send("/auth/approve", { userCode, scopes: ["write"] }, owner)).status, 400);
    assert.equal((await send("/auth/approve", { userCode, scopes: ["read"] }, owner)).status, 200);
    const { token } = await enrollmentData(h,"claim_access",{enrollmentId});
    const agent = { authorization: "Bearer " + token };
    assert.deepEqual(await (await send("/auth/me", null, agent)).json(), {
      instance: "bot@mac", kind: "agent", provider: "token", scopes: ["read"],
    });
    assert.equal((await send("/auth/pending", null, agent)).status, 403);
    assert.equal((await send("/auth/deny", { userCode }, agent)).status, 403);
    assert.equal((await send("/auth/revoke", { instance: "bot@mac" }, owner)).status, 200);
    assert.equal((await send("/auth/me", null, agent)).status, 401);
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
      assert.deepEqual(await (await h.req("/v1/reservations")).json(), { reservations: null });
      const cardUrl = new URL(snap.cards[0].url);
      assert.equal(cardUrl.pathname, "/s/hero");
      assert.ok(cardUrl.searchParams.get("rt"));

      assert.equal((await h.router(new Request("https://draugh.example.workers.dev/s/hero"))).status, 401);
      assert.equal((await h.router(new Request(cardUrl, { method: "HEAD" }))).status, 200);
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

  it("sends Cards with the main server's sandbox headers", async () => {
    const h = makeHarness({ publicRead: "board" });
    onTestFinished(() => h.sqlStorage.close());
    const origin = "https://draugh.example.workers.dev";
    await h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "html", content: "<main>Plan</main>" }) });
    for (const method of ["GET", "HEAD"]) {
      const reply = await h.router(new Request(`${origin}/s/plan`, { method }));
      const { headers } = reply;
      assert.equal(headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal((await reply.text()).includes("<main>Plan</main>"), method === "GET");
      const csp = headers.get("content-security-policy");
      assert.equal(csp, sandboxCsp(origin));
      assert.match(csp, /; sandbox allow-scripts$/);
      assert.equal(headers.get("referrer-policy"), "no-referrer");
    }
  });

  it("lays out an HTML Card like the main server: scripts first, arrowheads, then the Card's own styles", () => {
    const origin = "https://draugh.example.workers.dev";
    const render = (content) => renderSandboxHtml({ id: "plan", kind: "html", content }, "night", origin);
    const inOrder = (html, ...parts) => {
      const at = parts.map((part) => html.indexOf(part));
      assert.ok(at.every((index, i) => index > (at[i - 1] ?? -1)), at.join());
    };
    const listens = 'type: "desk:asset"';
    inOrder(render("<img src='/a/x.png'>"), listens, HTML_KIT_CSS, `</head><body>${ARROW_DEFS}<img src='/a/x.png'>`, "desk:size");
    const page = render('<html lang="en"><head><style>body{padding:0}</style></head><body class="x"><p>$&</p></body></html>');
    inOrder(page, '<html lang="en" data-palette="night"><head>', listens, HTML_KIT_CSS, "body{padding:0}", `<body class="x">${ARROW_DEFS}<p>$&</p>`, "desk:size", "</body></html>");
  });

  it("links a trace Card's file on the Worker's own address", () => {
    const origin = "https://draugh.example.workers.dev";
    const card = { id: "run", kind: "trace", title: "Run", content: JSON.stringify({ steps: [], assetUrl: "/a/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jsonl" }) };
    assert.ok(renderSandboxHtml(card, "night", origin).includes(`href="${origin}/a/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jsonl"`));
  });

  it("inserts the size script before a closing body or appends it when the end tag is omitted", () => {
    const render = (end) => renderSandboxHtml(
      { id: "plan", kind: "html", content: `<html><body>Plan${end}` }, "night", "https://draugh.example.workers.dev",
    );
    const open = render("");
    assert.match(open, /desk:size[\s\S]*<\/script>$/);
    assert.equal(render("</body></html>"), `${open}</body></html>`);
  });

  it("loads the scripts of the kits an HTML Card asks for, and adds nothing when it asks for none", () => {
    const { js } = kitAssets(["slides"]);
    for (const content of ["<main>Plan</main>", "<html><head></head><body>Plan</body></html>"]) {
      const render = (kits) => renderSandboxHtml({ id: "plan", kind: "html", content, kits }, "night", "https://draugh.example.workers.dev");
      assert.ok(render(["slides"]).includes(`<script>${js}</script></head>`));
      for (const kits of [undefined, [], ["issues"]]) assert.match(render(kits), /<\/style><\/head>/);
    }
  });

  it("puts the theme in its own sheet for every kind of Card", () => {
    const contents = { html: "<main>Plan</main>", md: "# Plan", diff: "+a", json: "{}", shader: "void main() {}", trace: "" };
    for (const [kind, content] of Object.entries(contents)) {
      const html = renderSandboxHtml({ id: "plan", kind, title: "Plan", content }, "peach", "https://draugh.example.workers.dev");
      assert.ok(html.includes(`<style id="desk-palette">${paletteCss("peach")}</style>`), kind);
    }
    const card = (content) => renderSandboxHtml({ id: "plan", kind: "html", content }, "peach", "https://draugh.example.workers.dev");
    assert.equal(card(undefined), card(""));
  });

  it("connects a Card's scrolling and input to the Board only inside an app frame", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const origin = "https://draugh.example.workers.dev";
    const content = "<html><head></head><body><main>Plan</main></body></html>";
    await h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "html", content }) });

    const open = async (path, { framed = true, name = "" } = {}) => {
      const html = await (await h.req(path)).text();
      const listeners = { message: [], wheel: [], keydown: [], click: [] };
      const posts = [];
      const paletteSheet = { textContent: /<style id="desk-palette">([^<]*)/.exec(html)?.[1] };
      const parent = { postMessage: (message, target) => posts.push({ ...message, target }) };
      const addEventListener = (type, run) => listeners[type]?.push(run);
      const page = {
        document: { readyState: "loading", body: null, documentElement: { scrollHeight: 900, dataset: {} }, addEventListener, getElementById: (id) => (id === "desk-palette" ? paletteSheet : null) },
        addEventListener,
        name,
        setTimeout: (run) => run(),
        Element: class {},
        innerHeight: 300,
        scrollY: 0,
        scrollBy: (x, y) => (page.scrollY += x.top ?? y),
      };
      page.window = page;
      page.parent = framed ? parent : page;
      for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) runInNewContext(script, page);
      const send = (type, event) => {
        let prevented = false;
        for (const run of listeners[type]) run({ preventDefault: () => (prevented = true), cancelable: true, timeStamp: 1000, ...event });
        return prevented;
      };
      return { page, posts, listeners, send, parent, paletteSheet, types: () => posts.map((post) => post.type) };
    };

    const board = await open("/s/plan?palette=night&rev=1");
    assert.deepEqual(board.posts, [{ type: "desk:size", cardId: "plan", height: 900, target: origin }]);
    const scroll = { type: "desk:scroll", dy: 40 };
    board.send("message", { source: board.parent, origin: "https://evil.example", data: scroll });
    board.send("message", { source: {}, origin, data: scroll });
    assert.equal(board.page.scrollY, 0);
    board.send("message", { source: board.parent, origin, data: scroll });
    assert.deepEqual(board.posts.at(-1), { cardId: "plan", type: "desk:scroll-state", top: 40, max: 600, target: origin });
    board.page.scrollY = 600;
    const wheel = { deltaX: 0, deltaY: 30, deltaMode: 0 };
    const space = { key: " ", code: "Space" };
    const posted = board.posts.length;
    assert.deepEqual([board.send("wheel", wheel), board.send("keydown", space)], [false, false]);
    assert.equal(board.posts.length, posted);
    board.send("message", { source: board.parent, origin, data: { type: "desk:board-input", on: true } });
    assert.deepEqual([board.send("wheel", wheel), board.send("keydown", space)], [true, true]);
    assert.deepEqual(board.types().slice(posted), ["desk:wheel", "desk:key"]);
    assert.equal(board.paletteSheet.textContent, paletteCss("night"));
    board.send("message", { source: board.parent, origin, data: { type: "desk:palette", palette: "peach" } });
    assert.equal(board.paletteSheet.textContent, paletteCss("peach"));
    assert.equal(board.page.document.documentElement.dataset.palette, "peach");

    const [, src, name] = /<iframe src="([^"]+)".* name="([^"]+)"/.exec(await (await h.req("/p/plan")).text());
    const permalinkFrame = await open(new URL(src.replaceAll("&amp;", "&")).pathname, { name });
    const alone = await open("/s/plan?palette=night&rev=1", { framed: false });
    assert.deepEqual(permalinkFrame.types(), ["desk:size"]);
    for (const { listeners } of [permalinkFrame, alone]) {
      assert.deepEqual([listeners.wheel, listeners.keydown, listeners.click], [[], [], []]);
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

  it("rejects competing titles on the same body and preserves the version for an unchanged save", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const save = (title, baseVersion) => h.req("/v1/cards/plan", {
      method: "PUT", body: JSON.stringify({ kind: "html", content: "one", title, baseVersion }),
    });
    const { baseVersion } = await (await save("First", null)).json();
    const renamed = await save("Second", baseVersion.slice(7));
    assert.equal(renamed.status, 200);
    const current = (await renamed.json()).baseVersion;
    const stale = await save("Third", baseVersion);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.details.currentBaseVersion, current);
    assert.equal(h.store.getCard("main", "plan").title, "Second");
    assert.equal((await (await save("Second", current)).json()).baseVersion, current);
    await h.req("/v1/cards/plan", { method: "DELETE" });
    const replacement = await save("Replacement", null);
    assert.equal(replacement.status, 200);
    assert.equal((await save("Stale", baseVersion)).status, 409);
    assert.equal(h.store.getCard("main", "plan").title, "Replacement");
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

  it("keeps the layout owner private on read-only and agent Board responses", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const verify = vi.spyOn(h.store, "verifyGrantToken");
    for (const [kind, scopes] of [["human", ["read"]], ["agent", ["read", "write"]]]) {
      verify.mockResolvedValueOnce({ kind, instance: "viewer@cloudflare", scopes: new Set(scopes) });
      const response = await h.req("/v1/board", { headers: { authorization: "Bearer viewer" } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.has("X-Draugh-Layout-Owner"), false);
      assert.equal((await response.json()).readonly, !scopes.includes("write"));
    }
  });

  it("checks the owner and version before a recovered layout can change the Board", async () => {
    const h = makeHarness();
    try {
      await h.req("/v1/cards/hero", { method: "PUT", body: JSON.stringify({ kind: "html", content: "one", idempotencyKey: "one" }) });
      const snapshot = await h.req("/v1/board");
      const instance = snapshot.headers.get("X-Draugh-Layout-Owner");
      assert.equal(instance, "owner@cloudflare");
      const { seq } = await snapshot.json();
      const draw = (layoutGuard) => h.req("/v1/board/canvas", { method: "PUT", body: JSON.stringify({
        layoutGuard, upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [],
      }) });
      const move = (layoutGuard) => h.req("/v1/cards/hero/frame", { method: "PATCH", body: JSON.stringify({ layoutGuard, x: 24 }) });
      for (const send of [draw, move]) {
        await failure(send({ instance: "other@user" }), 409, "conflict", "Layout changed");
        await failure(send({ instance, seq: seq + 1 }), 409, "conflict", "Layout changed");
      }
      assert.equal((await move({ instance, seq })).status, 200);
      await failure(draw({ instance, seq }), 409, "conflict", "Layout changed");
      assert.equal((await draw({ instance, seq: seq + 1 })).status, 200);
      const emptyPatch = await h.req("/v1/cards/hero/frame", { method: "PATCH", body: "null" });
      assert.equal(emptyPatch.status, 200);
      assert.equal((await emptyPatch.json()).frame.x, 24);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("applies a browser's canvas changes and still replaces the canvas for older tabs", async () => {
    const h = makeHarness();
    try {
      const put = (body) => h.req("/v1/board/canvas", { method: "PUT", body: JSON.stringify(body) });
      const at = (id) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 });
      const frame = (id) => ({ id, name: id, x: 0, y: 0, w: 9, h: 9 });
      const human = { upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] };
      const canvas = async () => {
        const board = await (await h.req("/v1/board")).json();
        return [board.ink, board.frames].map((items) => items.map((item) => item.id));
      };
      assert.equal((await put({ ink: [at("bottom"), at("theirs"), at("gone")], frames: [frame("f1")] })).status, 200);
      await put({
        upsertShapes: [at("top"), at("restored")],
        upsertFrames: [frame("f2")],
        deleteShapeIds: ["gone"],
        deleteFrameIds: ["f1"],
        order: ["f2", "bottom", "restored", "top"],
      });
      assert.deepEqual(await canvas(), [["bottom", "theirs", "restored", "top"], ["f2"]]);
      assert.equal(h.store.boardHistory("main")[0].message, "update canvas");
      for (const part of [null, { deleteShapeIds: ["bottom"] }]) await failure(put(part), 400, "bad_request", "upsertShapes: Missing key");
      await put({ ...human, upsertShapes: [at("restored")], order: ["restored", "top"] });
      assert.deepEqual(await canvas(), [["bottom", "theirs", "restored", "top"], ["f2"]]);
      await put({ ...human, upsertShapes: [at("new")] });
      assert.deepEqual(await canvas(), [["bottom", "theirs", "restored", "top", "new"], ["f2"]]);
      await put({ ink: [at("top"), at("bottom")], frames: [] });
      assert.deepEqual(await canvas(), [["top", "bottom"], []]);
    } finally {
      h.sqlStorage.close();
    }
  });

  it("patches and deletes canvas items by the names the main server uses", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const patch = async (body) => (await h.req("/v1/board/canvas", { method: "PATCH", body: JSON.stringify(body) })).json();
    const box = { seed: 1, kind: "rect", x1: 0, y1: 0, x2: 10, y2: 10 };
    const binding = { targetKind: "shape", targetId: "a", anchor: "n" };
    const made = await patch({
      upsertShapes: [
        { ...box, id: "a", label: "old", richText: [] },
        { ...box, id: "arrow", kind: "arrow", curve: { x: 5, y: 5 }, waypoints: [{ x: 1, y: 1 }], startBinding: binding, endBinding: binding },
        { ...box, id: "in-frame", parentId: "inner" },
        { ...box, id: "in-group", groupId: "g" },
        { seed: 1, kind: "stroke", size: 4, points: [[1, 2, 0.5]] },
      ],
      upsertFrames: [
        { id: "outer", name: "Outer", x: 0, y: 0, w: 50, h: 50, groupId: "g" },
        { id: "inner", name: "Inner", x: 0, y: 0, w: 20, h: 20, parentId: "outer" },
        { name: "No id", x: 0, y: 0, w: 5, h: 5 },
      ],
    });
    const [stroke, spare] = [made.ink.at(-1).id, made.frames.at(-1).id];
    assert.match(`${stroke} ${spare}`, /^sh-\d+ fr-\d+$/);

    const { ink, frames } = await patch({
      patchShapes: [{ id: "a", label: "new", x2: 30 }, { id: "arrow", x1: 3, curve: null }, { id: "arrow", dy: 2, endBinding: binding }, { id: stroke, dx: 1 }],
      patchFrames: [{ id: "outer", dx: 100 }, { id: "outer", dx: 1, name: "Moved" }],
      deleteFrameIds: [spare],
    });
    assert.deepEqual(ink, [
      { ...box, id: "a", label: "new", x2: 30 },
      { ...box, id: "arrow", kind: "arrow", x1: 3, y1: 2, x2: 15, y2: 0, waypoints: [{ x: 6, y: -3 }], endBinding: binding },
      { ...box, id: "in-frame", parentId: "inner", x1: 101, x2: 111 },
      { ...box, id: "in-group", groupId: "g", x1: 101, x2: 111 },
      { id: stroke, seed: 1, kind: "stroke", size: 4, points: [[2, 2, 0.5]] },
    ]);
    assert.deepEqual(frames.map(({ id, name, x }) => [id, name, x]), [["outer", "Moved", 101], ["inner", "Inner", 101]]);

    const missing = await patch({ deleteShapeIds: ["a"], patchShapes: [{ id: "gone", dx: 1 }] });
    assert.deepEqual(missing, { error: { code: "not_found", message: "shape gone not found" } });
    const left = await patch({ deleteShapeIds: ["a", "arrow"], deleteFrameIds: ["inner"] });
    assert.deepEqual([left.ink, left.frames].map((items) => items.map((item) => item.id)), [["in-frame", "in-group", stroke], ["outer"]]);
    const old = await patch({ deleteShapes: ["in-frame"], deleteFrames: ["outer"] });
    assert.deepEqual([old.ink.length, old.frames.length], [2, 0]);
  });

  it("answers a changesOnly edit with only the items it changed or deleted", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const patch = async (body) => (await h.req("/v1/board/canvas", { method: "PATCH", body: JSON.stringify(body) })).json();
    const at = (id) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 });
    const frame = (id) => ({ id, name: id, x: 0, y: 0, w: 9, h: 9 });
    await patch({ upsertShapes: ["a", "b", "c"].map(at), upsertFrames: ["f", "g", "k"].map(frame) });
    const { seq, ...changed } = await patch({
      changesOnly: true,
      upsertShapes: [at("b")], patchShapes: [{ id: "a", dx: 1 }], deleteShapeIds: ["c", "never"],
      patchFrames: [{ id: "f", name: "New" }], deleteFrameIds: ["g"],
    });
    assert.deepEqual(changed, {
      ink: [{ ...at("a"), x1: 1, x2: 10 }], frames: [{ ...frame("f"), name: "New" }], deletedShapeIds: ["c"], deletedFrameIds: ["g"],
    });
    const { ink, frames } = h.store.boardView("main");
    assert.deepEqual([ink.length, frames.length, seq], [2, 2, 2]);
    assert.deepEqual(await patch(null), { seq: 3, ink, frames });
  });

  it("moves every part of a canvas item and whatever belongs to it", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const patch = async (body) => (await h.req("/v1/board/canvas", { method: "PATCH", body: JSON.stringify(body) })).json();
    const at = (id, extra) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9, ...extra });
    const frame = (id, extra) => ({ id, name: id, x: 0, y: 0, w: 9, h: 9, ...extra });
    await patch({
      upsertShapes: [
        at("arrow", { curve: { x: 5, y: 5 }, waypoints: [{ x: 1, y: 1 }] }),
        { id: "stroke", seed: 1, kind: "stroke", size: 4, points: [[1, 2, 0.5]] },
        at("held", { parentId: "moved" }), at("lead", { groupId: "pair" }), at("mate", { groupId: "pair" }),
        at("still"),
      ],
      upsertFrames: [frame("moved")],
    });
    const { ink, frames } = await patch({
      patchShapes: [{ id: "arrow", dx: 4, dy: 2 }, { id: "stroke", dx: 1, dy: 3 }, { id: "held", label: "Held" }, { id: "lead", dx: 7 }],
      patchFrames: [{ id: "moved", dx: 100, dy: 10 }, { id: "moved", dx: 1, dy: 1 }, { id: "moved", dy: 5 }],
    });
    assert.deepEqual(ink, [
      at("arrow", { x1: 4, y1: 2, x2: 13, y2: 11, curve: { x: 9, y: 7 }, waypoints: [{ x: 5, y: 3 }] }),
      { id: "stroke", seed: 1, kind: "stroke", size: 4, points: [[2, 5, 0.5]] },
      at("held", { parentId: "moved", label: "Held", x1: 101, y1: 16, x2: 110, y2: 25 }),
      at("lead", { groupId: "pair", x1: 7, x2: 16 }),
      at("mate", { groupId: "pair", x1: 7, x2: 16 }),
      at("still"),
    ]);
    assert.deepEqual(frames.map(({ x, y }) => [x, y]), [[101, 16]]);

    const later = await patch({ patchFrames: [{ id: "moved", dy: 1 }] });
    assert.deepEqual([later.frames[0].y, later.ink[2].y1], [17, 17]);
    assert.equal(h.store.boardHistory("main")[0].message, "mutate canvas");
    const missing = await patch({ patchFrames: [{ id: "gone" }, { id: "lost" }] });
    assert.deepEqual(missing, { error: { code: "not_found", message: "frame gone, lost not found" } });
  });

  it("moves the contents of deleted frames into the nearest frame that is left", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const patch = async (body) => (await h.req("/v1/board/canvas", { method: "PATCH", body: JSON.stringify(body) })).json();
    const at = (id, extra) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9, ...extra });
    const frame = (id, extra) => ({ id, name: id, x: 0, y: 0, w: 9, h: 9, ...extra });
    await patch({
      upsertShapes: [at("deep", { parentId: "inner" }), at("free"), at("looped", { parentId: "loop-a" }), at("orphan")],
      upsertFrames: [
        frame("outer"), frame("middle", { parentId: "outer" }), frame("inner", { parentId: "middle" }),
        frame("beside", { parentId: "middle" }), frame("loop-a", { parentId: "loop-b" }), frame("loop-b"),
      ],
    });
    // Boards saved before frames were checked can hold a loop of frames, or an item whose frame is gone.
    h.sqlStorage.sql.exec("UPDATE boards SET state = json_set(state, '$.canvasFrames[5].parentId', 'loop-a', '$.canvasShapes[3].parentId', 'gone')");
    const lifted = await patch({ deleteFrameIds: ["middle", "inner", "loop-a", "loop-b"], patchFrames: [{ id: "outer", dx: 100 }] });
    assert.deepEqual(lifted.ink, [at("deep", { parentId: "outer", x1: 100, x2: 109 }), at("free"), at("looped"), at("orphan")]);
    assert.deepEqual(lifted.frames, [frame("outer", { x: 100 }), frame("beside", { parentId: "outer", x: 100 })]);

    const { frames: [, , made] } = await patch({ upsertFrames: [{ name: "New", x: 0, y: 0, w: 9, h: 9 }] });
    await patch({ upsertShapes: [at("free", { parentId: made.id })] });
    const alone = await patch({ deleteFrameIds: [made.id] });
    assert.deepEqual(alone.ink[1], at("free"));
    const again = await patch({ upsertFrames: [{ name: "Next", x: 0, y: 0, w: 9, h: 9 }] });
    const moved = await patch({ patchFrames: [{ id: again.frames[2].id, dx: 5 }] });
    assert.deepEqual(moved.ink[1], at("free"));
    const both = await patch({ upsertFrames: [{ name: "Last", x: 0, y: 0, w: 9, h: 9 }] });
    assert.deepEqual(both.frames.slice(-2).map(({ name }) => name), ["Next", "Last"]);
  });

  it("refuses canvas edits that the main server refuses, and saves none of them", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const send = (method, body) => h.req("/v1/board/canvas", { method, body: JSON.stringify(body) });
    const at = (id, extra) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9, ...extra });
    const frame = (id, extra) => ({ id, name: id, x: 0, y: 0, w: 9, h: 9, ...extra });
    const many = (count, make) => Array.from({ length: count }, (_, i) => make(`n${i}`));
    const human = { upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] };
    await send("PATCH", {
      upsertShapes: [at("fixed", { locked: true }), at("held", { parentId: "shut" }), at("free")],
      upsertFrames: [frame("shut", { locked: true }), frame("open")],
    });
    const saved = h.store.getBoardState("main");
    const cycle = { upsertFrames: [frame("a", { parentId: "b" }), frame("b", { parentId: "a" })] };
    const refused = [
      ["PATCH", { patchShapes: [{ id: "fixed", dx: 1 }] }, "fixed: unlock before editing"],
      ["PATCH", { deleteShapeIds: ["fixed"] }, "fixed: unlock before editing"],
      ["PATCH", { patchShapes: [{ id: "held", dx: 1 }] }, "held: unlock before editing"],
      ["PATCH", { patchFrames: [{ id: "shut", name: "New" }] }, "shut: unlock before editing"],
      ["PATCH", { patchShapes: [{ id: "free", parentId: "gone" }] }, "free: missing parent frame"],
      ["PATCH", { ...cycle, patchFrames: [{ id: "open", dx: 1 }] }, "a: frame cycle"],
      ["PUT", { ...human, ...cycle }, "a: frame cycle"],
      ["PATCH", { upsertShapes: many(1998, at) }, "a board holds at most 2000 canvas shapes"],
      ["PATCH", { upsertFrames: many(199, frame) }, "a board holds at most 200 canvas frames"],
      ["PUT", { ink: many(2001, at), frames: [] }, "a board holds at most 2000 canvas shapes"],
    ];
    for (const [method, body, message] of refused) await failure(send(method, body), 400, "bad_request", message);
    assert.deepEqual(h.store.getBoardState("main"), saved);

    assert.equal((await send("PATCH", { patchShapes: [{ id: "fixed", locked: false, dx: 1 }, { id: "free", dx: 1 }] })).status, 200);
    assert.equal((await send("PATCH", { upsertShapes: many(1997, at), upsertFrames: many(198, frame) })).status, 200);
    await send("PUT", { ...human, deleteFrameIds: ["shut"] });
    assert.deepEqual(h.store.getBoardState("main").canvasShapes[1], at("held"));
  });

  it("refuses canvas items with missing or wrong fields, and saves none of them", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const box = { id: "a", kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 };
    const text = { id: "t", kind: "text", x: 0, y: 0, size: 16, text: "Hi" };
    const stroke = { id: "s", kind: "stroke", size: 4, points: [] };
    const human = { upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] };
    const send = (method, body, path = "/v1/board/canvas") => h.req(path, { method, body: JSON.stringify(body) });
    await send("PATCH", { upsertShapes: [box, text, stroke] });
    const saved = h.store.getBoardState("main");
    const refused = [
      ["PATCH", { upsertShapes: [box, { ...box, x1: "0" }] }, "upsertShapes.1.x1: Expected number"],
      ["PATCH", { upsertShapes: "all" }, "upsertShapes: Expected array"],
      ["PATCH", { upsertFrames: [{ x: 0, y: 0, w: 1, h: 1 }] }, "upsertFrames.0.name: Missing key"],
      ["PATCH", { patchShapes: [{ id: "a", dx: null }] }, "patchShapes.0.dx: Expected number"],
      ["PATCH", { deleteShapeIds: [7] }, "deleteShapeIds.0: Expected string"],
      ["PATCH", { deleteFrameIds: "f" }, "deleteFrameIds: Expected array"],
      ["PATCH", { patchShapes: [{ id: "a", x: 1, highlighter: true }] }, "shape a is a rect; x, highlighter does not apply"],
      ["PATCH", { patchShapes: [{ id: "t", label: "Hi" }] }, "shape t is a text; label does not apply"],
      ["PATCH", { patchShapes: [{ id: "s", text: "Hi" }] }, "shape s is a stroke; text does not apply"],
      ["PUT", { ink: [{ ...box, id: undefined }], frames: [] }, "ink.0.id: Missing key"],
      ["PUT", { ink: [], frames: [null] }, "frames.0: Expected object"],
      ["PUT", { ...human, upsertShapes: [{ ...box, x1: null }] }, "upsertShapes.0.x1: Expected number"],
      ["PUT", { ...human, upsertFrames: [{ id: "f" }] }, "upsertFrames.0.name: Missing key"],
      ["POST", { primitives: [{ kind: "rect" }] }, "primitives.0.x: Missing key", "/v1/canvas/primitives"],
      ["POST", { action: "wipe" }, 'action: Expected "add" | "clear"', "/v1/canvas/primitives"],
      ["POST", { action: "clear", ids: "p1" }, "ids: Expected array", "/v1/canvas/primitives"],
    ];
    for (const [method, body, message, path] of refused) await failure(send(method, body, path), 400, "bad_request", message);
    assert.deepEqual(h.store.getBoardState("main"), saved);
  });

  it("keeps the human's colours for the human, and names an agent's drawings", () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const agent = { kind: "agent", instance: "claude@mac" };
    const human = { kind: "human", instance: "owner@cloudflare" };
    const box = (id, extra) => ({ id, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9, ...extra });
    const upsertShapes = [box("plain"), box("red", { color: "#F43F5E" }), box("own", { color: "#00AA00" })];
    const colours = (edit, caller) => h.store.mutateCanvas("main", edit, caller).value.ink.map(({ color }) => color);
    assert.deepEqual(colours({ upsertShapes }, agent), ["#2f3cff", "#2f3cff", "#00aa00"]);
    assert.deepEqual(colours({ patchShapes: [{ id: "own", label: "Hi" }] }, agent), ["#2f3cff", "#2f3cff", "#00aa00"]);
    const patchShapes = [{ id: "own", color: "#d62839" }];
    assert.deepEqual(colours({ patchShapes }, agent), ["#2f3cff", "#2f3cff", "#2f3cff"]);
    assert.deepEqual(colours({ patchShapes }, human), ["#2f3cff", "#2f3cff", "#d62839"]);
    assert.deepEqual(colours({ upsertShapes }, human), [undefined, "#F43F5E", "#00AA00"]);

    const seeds = () => h.store.getBoardState("main").canvasShapes.map(({ seed }) => seed);
    const first = seeds();
    assert.equal(new Set(first).size, 3);
    assert.ok(first.every((seed) => seed > 0));
    h.store.setHumanCanvas("main", { ink: upsertShapes, frames: [] }, human);
    assert.deepEqual(seeds(), first);

    const draw = { kind: "rect", x: 0, y: 0, w: 9, h: 9, author: "someone@else" };
    const { primitives } = h.store.setAgentPrimitives("main", { primitives: [draw, { ...draw, color: "#00aa00" }] }, agent).value;
    const { author: _author, ...drawn } = draw;
    assert.deepEqual(primitives, [
      { ...drawn, id: "p1", color: "#2f3cff", author: "claude@mac" }, { ...drawn, id: "p2", color: "#00aa00", author: "claude@mac" },
    ]);
  });

  it("grows a box to fit its label, and keeps arrows on what they are bound to", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const patch = async (body) => (await h.req("/v1/board/canvas", { method: "PATCH", body: JSON.stringify(body) })).json();
    await h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "md", content: "Plan", frame: { x: 500, y: 0, w: 200, h: 100 } }) });
    const at = (id, extra) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 100, y2: 40, ...extra });
    const to = (targetKind, targetId, anchor) => ({ targetKind, targetId, anchor });
    const ends = async (body) => {
      const { ink } = await patch(body);
      return ink.filter(({ kind }) => kind === "arrow").map(({ x1, y1, x2, y2 }) => [x1, y1, x2, y2]);
    };
    const made = await ends({
      upsertShapes: [
        at("box"), at("tall", { label: "one\ntwo\nthree", autoSize: true }),
        at("a", { kind: "arrow", startBinding: to("shape", "box", "e"), endBinding: to("card", "plan", "w") }),
        at("b", { kind: "arrow", startBinding: to("shape", "tall", "s"), endBinding: to("frame", "f", "n") }),
      ],
      upsertFrames: [{ id: "f", name: "F", x: 0, y: 300, w: 100, h: 50 }],
    });
    assert.deepEqual(made, [[100, 20, 500, 50], [50, 105, 50, 300]]);
    const moved = await ends({ patchShapes: [{ id: "box", dy: 10 }], patchFrames: [{ id: "f", dx: 20 }] });
    assert.deepEqual(moved, [[100, 30, 500, 50], [50, 105, 70, 300]]);
    const { ink } = await patch({ deleteShapeIds: ["box"] });
    const loose = ink.find(({ id }) => id === "a");
    assert.deepEqual([loose.x1, loose.y1, "startBinding" in loose, "endBinding" in loose], [100, 30, false, true]);
  });

  it("opens, edits and saves again a Board whose saved canvas breaks today's rules", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const send = (method, body) => h.req("/v1/board/canvas", { method, body: JSON.stringify(body) });
    const patch = async (body) => (await send("PATCH", body)).json();
    const at = (id, extra) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9, ...extra });
    const bound = { targetKind: "shape", targetId: "blob", anchor: "n" };
    const inFrame = { targetKind: "frame", targetId: "bare", anchor: "n" };
    const save = (canvas) => h.sqlStorage.sql.exec("UPDATE boards SET state = json_patch(state, ?)", JSON.stringify(canvas));
    h.store.getBoardState("main");
    save({
      canvasShapes: [
        null, "junk", at("sound"), { ...at("unseeded"), seed: null }, { kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 },
        { id: "blob", kind: "blob", x: 1, x1: "2", y1: 3, curve: { x: 4 }, waypoints: [null, { x: 5, y: 6 }], points: [7, [8, 9, 1]] },
        { id: "flat", kind: "stroke", points: "none", waypoints: 3 }, { id: 7, kind: "text" },
        at("arrow", { kind: "arrow", startBinding: bound }), at("other", { kind: "arrow", endBinding: inFrame }),
      ],
      canvasFrames: [null, { id: "bare" }, { name: "No id", x: 0, y: 0, w: 9, h: 9 }],
      agentPrimitives: [null, { kind: "rect" }, { id: "old" }],
    });
    const board = h.store.boardView("main");
    const ids = [board.ink, board.frames, board.primitives].map((items) => items.map(({ id }) => id));
    assert.deepEqual(ids, [["sound", "unseeded", "sh-7", "blob", "flat", "sh-8", "arrow", "other"], ["bare", "fr-2"], ["p2", "old"]]);
    assert.ok(board.ink.every(({ seed }) => seed > 0));

    const same = await patch({ changesOnly: true });
    assert.deepEqual([same.ink, same.frames], [[], []]);
    const moves = ["blob", "flat"].map((id) => ({ id, dx: 10, dy: 10 }));
    const { ink } = await patch({ changesOnly: true, patchShapes: [...moves, { id: "blob", text: "Any field" }], patchFrames: [{ id: "bare", dx: 1 }] });
    const [, , , blob, flat] = board.ink;
    assert.deepEqual(ink, [
      { ...blob, x: 11, y1: 13, curve: { x: 14 }, waypoints: [null, { x: 15, y: 16 }], points: [7, [18, 19, 1]], text: "Any field" },
    ]);
    assert.deepEqual(h.store.boardView("main").ink[4], flat);

    const human = { upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] };
    const { ink: held, frames } = h.store.boardView("main");
    assert.equal((await send("PUT", { ...human, upsertShapes: [{ ...blob, x: 50 }], upsertFrames: [{ id: "bare", x: 2 }] })).status, 200);
    assert.deepEqual([h.store.boardView("main").ink[3].x, h.store.boardView("main").frames[0]], [50, { id: "bare", x: 2 }]);
    assert.equal((await send("PUT", { ink: held, frames })).status, 200);
    assert.deepEqual(h.store.boardView("main").ink, held);
    await failure(send("PUT", { ink: [{ ...held[0], x1: "0" }], frames }), 400, "bad_request", "ink.0.x1: Expected number");
    const cleared = await patch({ deleteShapeIds: held.map(({ id }) => id), deleteFrameIds: ["bare", "fr-2"] });
    assert.deepEqual([cleared.ink, cleared.frames], [[], []]);
  });

  it("renames a Board over MCP and refuses an empty name", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const side = h.store.createBoard({ name: "Side" }).id;
    const rename = async (args, board = "main") => {
      const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rename_board", arguments: args } };
      return (await (await h.req(`/mcp?board=${board}`, { method: "POST", body: JSON.stringify(body) })).json()).result;
    };
    assert.equal(JSON.parse((await rename({ name: " Plans " })).content[0].text).name, "Plans");
    await rename({ boardId: side, name: "Aside" });
    assert.deepEqual(h.store.workspaceView().boards.map(({ id, name }) => [id, name]), [["main", "Plans"], ["side", "Aside"]]);
    assert.deepEqual(h.workspaceBroadcasts.map(({ boardId, marksOnly }) => [boardId, marksOnly]), [["main", false], ["side", false]]);
    for (const args of [{}, { name: " " }]) assert.deepEqual([(await rename(args)).isError, (await rename(args)).content[0].text], [true, "board name is required"]);
    await failure(h.req("/v1/boards/main", { method: "PATCH", body: JSON.stringify({ name: "" }) }), 400, "bad_request", "board name is required");
    const list = await h.req("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const tool = (await list.json()).result.tools.find(({ name }) => name === "rename_board");
    assert.match(tool.description, /name/);
    assert.deepEqual(tool.inputSchema, { type: "object", required: ["name"], properties: { boardId: { type: "string" }, name: { type: "string" } } });
  });

  it("detaches only the arrow end that a patch moves, and drops styling only with its text", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const patch = async (body) => (await h.req("/v1/board/canvas", { method: "PATCH", body: JSON.stringify(body) })).json();
    const binding = { targetKind: "shape", targetId: "a", anchor: "n" };
    const at = (id, extra) => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9, ...extra });
    const arrow = at("arrow", { kind: "arrow", startBinding: binding, endBinding: binding, richText: [] });
    const note = { id: "note", seed: 1, kind: "text", x: 0, y: 0, size: 16, text: "Old", richText: [] };
    const kept = {
      color: ["startBinding", "endBinding", "richText"],
      dx: ["richText"], dy: ["richText"],
      x1: ["endBinding", "richText"], y1: ["endBinding", "richText"],
      x2: ["startBinding", "richText"], y2: ["startBinding", "richText"],
      label: ["startBinding", "endBinding"],
    };
    for (const [field, fields] of Object.entries(kept)) {
      const value = field === "color" || field === "label" ? "#123456" : 1;
      const { ink } = await patch({ upsertShapes: [arrow, at("a")], patchShapes: [{ id: "arrow", [field]: value }] });
      assert.deepEqual(["startBinding", "endBinding", "richText"].filter((key) => key in ink[0]), fields, field);
    }
    const texts = await patch({ upsertShapes: [note, { ...note, id: "kept" }], patchShapes: [{ id: "note", text: "New" }, { id: "kept", x: 1 }] });
    assert.deepEqual(texts.ink.slice(-2).map((item) => [item.text, "richText" in item]), [["New", false], ["Old", true]]);
  });

  it("lists the canvas and upload tools' arguments over MCP", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const list = await h.req("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const { tools } = (await list.json()).result;
    const upload = tools.find((tool) => tool.name === "upload_asset");
    assert.match(upload.description, /contentType or filename/);
    assert.deepEqual(upload.inputSchema, {
      type: "object", required: ["dataBase64"], properties: { contentType: { type: "string" }, filename: { type: "string" }, dataBase64: { type: "string" } },
    });
    const argumentTypes = (name) => {
      const { description, inputSchema } = tools.find((tool) => tool.name === name);
      assert.match(description, /canvas/);
      return Object.fromEntries(Object.entries(inputSchema.properties).map(([key, { type }]) => [key, type]));
    };
    assert.deepEqual(argumentTypes("canvas_draw"), { action: "string", primitives: "array", ids: "array", board: "string" });
    assert.deepEqual(tools.find((tool) => tool.name === "canvas_draw").inputSchema.properties.action.enum, ["add", "clear"]);
    assert.deepEqual(argumentTypes("mutate_canvas"), {
      changesOnly: "boolean",
      upsertShapes: "array", patchShapes: "array", deleteShapeIds: "array",
      upsertFrames: "array", patchFrames: "array", deleteFrameIds: "array", board: "string",
    });
  });

  it("adds agent drawings without ids and clears them by action", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const draw = async (body) => {
      const reply = await h.req("/v1/canvas/primitives", { method: "POST", body: JSON.stringify(body) });
      return (await reply.json()).primitives.map((item) => item.id);
    };
    const box = { kind: "rect", x: 0, y: 0, w: 9, h: 9 };
    const [first, second] = await draw({ primitives: [box, { ...box, kind: "text" }] });
    assert.notEqual(first, second);
    assert.equal(h.store.boardHistory("main")[0].message, "draw primitives");
    assert.deepEqual(await draw({ action: "add", primitives: [{ ...box, id: "mine" }] }), [first, second, "mine"]);
    assert.deepEqual(await draw({ action: "clear", ids: [first] }), [second, "mine"]);
    assert.deepEqual(await draw({ mode: "clear", ids: ["mine"] }), [second]);
    assert.deepEqual(await draw({ mode: "replace", primitives: [{ ...box, id: "only" }] }), ["only"]);
    assert.deepEqual(await draw({ action: "clear" }), []);
    assert.deepEqual(await draw({ primitives: [{ ...box, id: "p2" }] }), ["p2"]);
    assert.deepEqual(await draw({ primitives: [box, box] }), ["p2", "p3", "p4"]);
  });

  it("checks card pins on create and edit, then keeps the note on the floor after deletion", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const post = (body) => h.req("/v1/marks", { method: "POST", body: JSON.stringify(body) });
    const edit = (body) => h.req("/v1/marks/m1", { method: "PATCH", body: JSON.stringify(body) });
    const floor = { cardId: null, x: 1, y: 2, w: 3, h: 4 };
    const box = { ...floor, cardId: "plan" };
    const pin = { ref: { kind: "card", id: "plan" } };
    for (const target of [box, pin, { ...box, ...pin }]) assert.equal((await post({ target })).status, 404);
    assert.equal((await post({ cardId: "plan" })).status, 404);
    const req = { target: floor, anchor: { x: 20, y: 30 }, text: "keep", idempotencyKey: "m" };
    const mark = await (await post(req)).json();
    assert.equal(mark.id, "m1");
    assert.deepEqual(mark.target, floor);
    for (const target of [box, pin]) assert.equal((await edit({ target, text: "lost" })).status, 404);
    const mismatch = await edit({ target: { ...floor, ...pin } });
    assert.equal(mismatch.status, 400);
    assert.deepEqual((await mismatch.json()).error, { code: "bad_request", message: 'target.cardId must be "plan" for a card ref.' });
    assert.equal(h.store.getBoardState("main").seq, 1);
    await h.req("/v1/cards/plan", { method: "PUT", body: JSON.stringify({ kind: "md", content: "plan" }) });
    const missing = await post({ target: { ...box, cardId: "other" } });
    assert.equal(missing.status, 404);
    assert.deepEqual((await missing.json()).error, { code: "not_found", message: "card other not found on the board." });
    assert.deepEqual((await (await edit({ target: box })).json()).target, box);
    const pinned = { ...req, target: pin, idempotencyKey: "p" };
    assert.equal((await (await post(pinned)).json()).target.cardId, "plan");
    await h.req("/v1/cards/plan", { method: "DELETE" });
    const detached = { cardId: null, ...req.anchor, w: 0, h: 0 };
    const saved = h.store.getBoardState("main");
    assert.deepEqual(saved.marks.map((m) => [m.target, m.text, m.seq, m.feedbackSeq]), [
      [detached, "keep", 5, 3], [detached, "keep", 5, 4],
    ]);
    assert.deepEqual((await (await post(pinned)).json()).target, detached);
    assert.equal(h.broadcasts.length, 5);
    assert.deepEqual((await (await edit({ target: floor })).json()).target, floor);
  });

  it("opens, forks, and restores retired cards as JSON but rejects new ones", async () => {
    const { store, sqlStorage } = makeHarness();
    onTestFinished(() => sqlStorage.close());
    const owner = { instance: "owner@cloudflare", kind: "human" };
    const content = '{"text":"saved"}';
    await assert.rejects(store.putCard("main", "saved", { kind: "x-post", content }, owner), /invalid card kind/);
    await store.putCard("main", "saved", { kind: "json", content }, owner);
    sqlStorage.sql.exec("UPDATE boards SET state = json_set(state, '$.cards[0].kind', 'x-post')");
    sqlStorage.sql.exec("UPDATE board_snapshots SET state = json_set(state, '$.cards[0].kind', 'x-post')");
    sqlStorage.sql.exec("UPDATE card_revisions SET kind = 'x-post'");
    const [{ sha }] = store.boardHistory("main");
    const [revision] = store.cardHistory("main", "saved");
    assert.equal(store.getCard("main", "saved").kind, "json");
    assert.equal((await store.forkCard("main", "saved", {}, owner)).card.kind, "json");
    assert.equal((await store.revertCard("main", { cardId: "saved", targetSha: revision.sha }, owner)).card.kind, "json");
    assert.equal(store.restoreBoard("main", sha, owner).state.cards[0].kind, "json");
    assert.equal(store.getCard("main", "saved").content, content);
  });

  it("preserves older marks and non-card pins when deleting a card with the same id", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const owner = { instance: "owner@cloudflare", kind: "human" };
    await h.store.putCard("main", "plan", { kind: "md", content: "plan" }, owner);
    const create = (target) => h.store.createMark("main", { target }, owner).value;
    h.store.setHumanCanvas("main", { ink: [{ id: "plan", kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 }], frames: [] }, owner);
    assert.deepEqual(create({ cardId: "plan" }).target, { cardId: "plan" });
    const shape = { cardId: null, ref: { kind: "shape", id: "plan" } };
    assert.deepEqual(create(shape).target, shape);
    const pin = create({ cardId: "plan", x: 7, y: 8, w: 9, h: 10 });
    h.sqlStorage.sql.exec("UPDATE boards SET state = json_remove(state, '$.marks[0].target', '$.marks[2].anchor')");
    const before = h.store.getBoardState("main").marks;
    h.store.deleteCard("main", "plan", owner);
    const marks = h.store.getBoardState("main").marks;
    assert.deepEqual(marks.slice(0, 2), before.slice(0, 2));
    assert.deepEqual(marks[2].target, { cardId: null, x: pin.target.x, y: pin.target.y, w: 0, h: 0 });
  });

  it("moves the anchor and ignores malformed anchor and target patches", () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const owner = { instance: "owner@cloudflare", kind: "human" };
    const { id, target } = h.store.createMark("main", { text: "keep" }, owner).value;
    const edit = (body) => h.store.updateMark("main", id, body, owner).value;
    const anchor = { x: 60, y: 90 };
    assert.deepEqual(edit({ anchor }).anchor, anchor);
    for (const invalid of ["bad", null]) {
      const saved = edit({ anchor: invalid, target: invalid });
      assert.deepEqual(saved.anchor, anchor);
      assert.deepEqual(saved.target, target);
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

  it("replays the original feedback receipt after resolution and refuses changes under the same key", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const { id } = await (await h.req("/v1/marks", { method: "POST", body: "{}" })).json();
    const submit = (fields) => h.req("/v1/feedback/submit", {
      method: "POST", headers: { "Idempotency-Key": "review-1" }, body: JSON.stringify(fields),
    });
    const review = { markIds: [id], message: "First pass" };
    const receipt = await (await submit(review)).json();
    assert.deepEqual(receipt.markIds, [id]);
    assert.equal(receipt.count, 1);
    const resolved = await (await h.req(`/v1/marks/${id}/resolve`, { method: "POST" })).json();
    assert.deepEqual(await (await submit(review)).json(), receipt);
    assert.deepEqual(await (await submit({ ...review, idempotencyKey: "ignored" })).json(), receipt);
    assert.equal((await submit({ ...review, message: "Second pass" })).status, 409);
    assert.equal((await submit({ ...review, markIds: ["m99"] })).status, 409);
    assert.deepEqual(h.store.replayEvents("main", resolved.seq), { seq: resolved.seq, events: [] });
    assert.deepEqual(h.broadcasts.map(({ event }) => event.type), ["mark.created", "review.submitted", "mark.resolved"]);
    assert.equal(h.broadcasts[1].event.message, review.message);
  });

  it("names the submitted Marks, their Card and the first Mark in a review event", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    for (const id of ["one", "two"]) await h.req(`/v1/cards/${id}`, { method: "PUT", body: "{}" });
    const mark = async (text, target) => (await h.req("/v1/marks", { method: "POST", body: JSON.stringify({ text, target }) })).json();
    const submit = async (body) => {
      await h.req("/v1/feedback/submit", { method: "POST", body: JSON.stringify(body) });
      return h.broadcasts.at(-1).event;
    };
    const card = (id) => ({ ref: { kind: "card", id } });
    const element = { selector: "h1", textSnippet: "Plan" };
    const first = await mark("Bigger", { ...card("one"), element });
    const second = await mark("Bolder", card("one"));
    const review = await submit({ message: " Please fix " });
    const digest = { status: "open", author: "owner@cloudflare", selector: null, snippet: null };
    assert.deepEqual([review.cardId, review.markId, review.markIds, review.message], ["one", first.id, [first.id, second.id], "Please fix"]);
    assert.deepEqual(review.marks, [
      { ...digest, id: first.id, cardId: "one", cardRev: 1, text: "Bigger", selector: "h1", snippet: "Plan", ...card("one") },
      { ...digest, id: second.id, cardId: "one", cardRev: 1, text: "Bolder", ...card("one") },
    ]);

    await mark("Here", card("two"));
    const shape = { ref: { kind: "shape", id: "box" } };
    const onShape = await mark("And here", shape);
    const mixed = await submit({ message: " " });
    assert.deepEqual([mixed.cardId, mixed.marks.map((item) => item.cardId), "message" in mixed], [null, ["two", null], false]);
    assert.deepEqual(mixed.marks[1], { ...digest, id: onShape.id, cardId: null, text: "And here", ...shape });
    const empty = await submit({});
    assert.deepEqual([empty.cardId, empty.markId, empty.marks, "message" in empty], [null, null, [], false]);
  });

  it("feeds `draugh watch --marks` each review once, on every board", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const side = h.store.createBoard({ name: "Side,  v1.2" }).id;
    const send = (path, body) => h.req(path, { method: "POST", body: JSON.stringify(body) });
    const review = async (board, text) => {
      await send(`/v1/marks?board=${board}`, { text });
      await send(`/v1/feedback/submit?board=${board}`, {});
    };
    await review("main", "Before it watched");
    const stop = new AbortController();
    const notices = [];
    const polled = vi.fn((url, init) => h.router(new Request(url, init)));
    const watching = followReviews(
      { baseUrl: "https://draugh.example.workers.dev", token: h.ownerToken, boardId: null, since: null, fetchImpl: polled, signal: stop.signal, reconnectMs: 5, boardRefreshMs: 5 },
      (notice) => notices.push(notice),
    );
    onTestFinished(async () => { stop.abort(); await watching; });
    await vi.waitFor(() => assert.ok(polled.mock.calls.filter(([url]) => url.endsWith("/mcp")).length > 4));
    await review("main", "Bigger title");
    await review(side, "Wrong colour");
    await vi.waitFor(() => assert.equal(notices.length, 2));
    const calls = polled.mock.calls.length;
    await vi.waitFor(() => assert.ok(polled.mock.calls.length > calls + 8));
    assert.equal(notices.length, 2);
    const all = notices.join("\n");
    assert.match(all, /on board main[\s\S]*Bigger title/);
    assert.match(all, /on board side-v1-2[\s\S]*Wrong colour/);
    assert.doesNotMatch(all, /Before it watched/);
  });

  /** Older versions let a Card or Board id have capitals and dots. */
  const renameSaved = (h, from, to) => {
    const swap = `replace(%, '"${from}"', '"${to}"')`;
    const swapped = (column) => `${column} = ${swap.replace("%", column)}`;
    h.sqlStorage.sql.exec(`UPDATE workspace_meta SET ${swapped("registry")}`);
    for (const table of ["boards", "board_snapshots"]) h.sqlStorage.sql.exec(`UPDATE ${table} SET ${swapped("state")}`);
    h.sqlStorage.sql.exec(`UPDATE board_events SET ${swapped("event")}`);
    h.sqlStorage.sql.exec("UPDATE card_revisions SET card_id = ? WHERE card_id = ?", to, from);
    for (const table of ["boards", "board_snapshots", "card_revisions", "board_events"])
      h.sqlStorage.sql.exec(`UPDATE ${table} SET board_id = ? WHERE board_id = ?`, to, from);
  };

  it("tells `draugh watch --marks` about reviews on Cards and Boards saved with capitals and dots", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const send = (path, body, method = "POST") => h.req(path, { method, body: JSON.stringify(body) });
    h.store.createBoard({ name: "side" });
    await send("/v1/cards/plan", { kind: "md", title: "Plan", content: "plan" }, "PUT");
    renameSaved(h, "side", "Side.V2");
    renameSaved(h, "plan", "Plan.V2");
    await send("/v1/marks", { text: "Bigger title", target: { cardId: "Plan.V2" } });
    await send("/v1/feedback/submit", {});
    await send("/v1/marks?board=Side.V2", { text: "Wrong colour" });
    await send("/v1/feedback/submit?board=Side.V2", {});
    const stop = new AbortController();
    const notices = [];
    const watching = followReviews(
      { baseUrl: "https://draugh.example.workers.dev", token: h.ownerToken, boardId: null, since: 0, fetchImpl: (url, init) => h.router(new Request(url, init)), signal: stop.signal, reconnectMs: 5, boardRefreshMs: 5 },
      (notice) => notices.push(notice),
    );
    onTestFinished(async () => { stop.abort(); await watching; });
    await vi.waitFor(() => assert.equal(notices.length, 2));
    const all = notices.join("\n");
    assert.match(all, /on board main[\s\S]*\(on card "Plan" \(Plan\.V2\)\): "Bigger title"/);
    assert.match(all, /on board Side\.V2[\s\S]*Wrong colour/);
  });

  it("refuses new Card ids the main server refuses, and keeps saved ones working", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const caller = { instance: "owner@cloudflare", kind: "human" };
    const put = (id, fields) => h.req(`/v1/cards/${id}`, { method: "PUT", body: JSON.stringify({ kind: "md", content: "new", ...fields }) });
    const fork = (id, fields = {}) => h.req(`/v1/cards/${id}/fork`, { method: "POST", body: JSON.stringify(fields) });
    for (const id of ["Plan", "plan.v2", "-plan", "%20plan"]) await failure(put(id), 400, "bad_request", "invalid card id");
    assert.equal((await put("plan", { content: "one" })).status, 200);
    for (const id of ["Copy", "copy.v2", 7]) await failure(fork("plan", { id }), 400, "bad_request", "invalid card id");
    assert.match((await (await fork("plan")).json()).id, /^plan-[0-9a-f]{6}$/);

    renameSaved(h, "plan", "Plan.V2");
    const [{ sha }] = h.store.cardHistory("main", "Plan.V2");
    const saved = await (await h.req("/v1/cards/Plan.V2")).json();
    assert.deepEqual([saved.id, saved.content], ["Plan.V2", "one"]);
    assert.equal((await put("Plan.V2", { content: "two", baseVersion: saved.baseVersion })).status, 200);
    assert.equal((await h.store.revertCard("main", { cardId: "Plan.V2", targetSha: sha }, caller)).card.content, "one");
    assert.match((await (await fork("Plan.V2")).json()).id, /^plan-v2-[0-9a-f]{6}$/);
    assert.equal((await h.req("/v1/cards/Plan.V2", { method: "DELETE" })).status, 200);
    assert.equal((await put("Plan.V2", { content: "back" })).status, 200);
  });

  it("keeps the ids of long Board and Project names within 64 characters", () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const name = "a".repeat(80);
    const stem = "a".repeat(48);
    const boards = [name, name, "é"].map((each) => h.store.createBoard({ name: each }).id);
    assert.deepEqual(boards, [stem, `${stem}-2`, "board"]);
    const projects = [name, name, "é"].map((each) => h.store.createProject(each).id);
    assert.deepEqual(projects, [stem, `${stem}-2`, "project"]);
  });

  it("creates a Board under the id it was asked for, as the main server does", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const create = (body) => h.req("/v1/boards", { method: "POST", body: JSON.stringify(body) });
    const made = await create({ name: "Launch plan", id: "launch_1" });
    assert.deepEqual([made.status, (await made.json()).id], [201, "launch_1"]);
    await failure(create({ name: "Other", id: "launch_1" }), 409, "conflict", "Board launch_1 already exists");
    await failure(create({ name: "Other", id: "Bad Id" }), 400, "bad_request", "invalid board id");
    const call = async (method, params) =>
      (await (await h.req("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
    const { content } = await call("tools/call", { name: "create_board", arguments: { name: "From an agent", id: "agent-board" } });
    assert.equal(JSON.parse(content[0].text).id, "agent-board");
    const { description, inputSchema } = (await call("tools/list", {})).tools.find((tool) => tool.name === "create_board");
    const text = { type: "string" };
    assert.deepEqual([description, inputSchema.properties, inputSchema.required], ["Create a new board inside a project.", { name: text, projectId: text, id: text }, ["name"]]);
  });

  it("polls events with the main server's cursors, names and permissions", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const { token } = await h.store.issueGrant({ instance: "helper@test", write: true }, "owner@cloudflare");
    const poll = async (params, authorization = `Bearer ${h.ownerToken}`) => {
      const reply = await h.req("/mcp", { method: "POST", headers: { authorization }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/poll", params }) });
      return reply.json();
    };
    const name = "draugh.card.written";
    const { result: start } = await poll({ name });
    assert.deepEqual([start.events, start.cursor, start.truncated], [[], "0", false]);
    await h.req("/v1/cards/one", { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ kind: "md", title: "One" }) });
    const { result } = await poll({ name, cursor: start.cursor });
    assert.deepEqual([result.events.map((event) => [event.name, event.data.cardId, event.data.card]), result.cursor], [[[name, "one", { title: "One", kind: "md" }]], "1"]);
    assert.equal(result.boardGeneration, start.boardGeneration);
    assert.ok(result.boardGeneration);
    assert.deepEqual((await poll({ name, cursor: "0" }, `Bearer ${token}`)).result.events, []);
    const unknown = await poll({ name: "draugh.nothing" });
    assert.deepEqual([unknown.jsonrpc, unknown.id, unknown.error.code], ["2.0", 1, -32023]);
    await h.req("/v1/marks", { method: "POST", body: JSON.stringify({ text: "Look" }) });
    const { result: marked } = await poll({ name: "draugh.mark.created", cursor: "0" });
    assert.deepEqual(marked.events.map((event) => event.data.mark.text), ["Look"]);

    const side = h.store.createBoard({ name: "Side" }).id;
    h.sqlStorage.sql.exec("UPDATE workspace_meta SET registry = json_set(registry, '$.boards[1].createdAt', 'later')");
    assert.equal((await poll({ name, arguments: { boardId: side } })).result.boardGeneration, "later");
    assert.deepEqual((await poll({ name, arguments: { boardId: "gone" } })).error, { code: -32023, message: "board gone not found" });
    const noRead = { store: h.store, caller: { kind: "agent", instance: "helper@test", scopes: new Set(["write"]) } };
    await assert.rejects(handleMcpPayload({ jsonrpc: "2.0", id: 1, method: "events/poll", params: { name } }, noRead), { status: 403 });
    h.sqlStorage.sql.exec("DELETE FROM board_events WHERE seq = 2");
    h.sqlStorage.sql.exec("UPDATE board_events SET seq = 9");
    assert.equal((await poll({ name, cursor: "7" })).result.truncated, true);
    assert.equal((await poll({ name, cursor: "8" })).result.truncated, false);
  });

  describe("hands each review to one session", () => {
    const START = Date.parse("2026-01-15T12:00:00.000Z");
    const open = () => {
      const h = makeHarness();
      vi.useFakeTimers({ toFake: ["Date"], now: START });
      onTestFinished(() => { vi.useRealTimers(); h.sqlStorage.close(); });
      const later = (seconds) => vi.setSystemTime(Date.now() + seconds * 1000);
      const listen = (receiver, seq, claims = false) => h.store.eventSource.listenForReviews("main", { receiver, seq, claims });
      const hand = (receiver, seq) => h.store.eventSource.handOverReviews("main", receiver, seq);
      const save = () => h.req("/v1/marks", { method: "POST", body: "{}" });
      const heardAt = () => ([...h.sqlStorage.sql.exec("SELECT seen_at FROM review_receivers")][0].seen_at - START) / 1000;
      return { h, later, listen, hand, save, heardAt };
    };

    it("through events/poll, and to the next one when that session ends", async () => {
      const { h, later } = open();
      const poll = async (cursor, session) => {
        const params = { name: "draugh.review.submitted", cursor, session };
        const reply = await h.req("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/poll", params }) });
        const { events, cursor: next } = (await reply.json()).result;
        return [events.map((event) => event.data.message), next];
      };
      const submit = async (message) => (await h.req("/v1/feedback/submit", { method: "POST", body: JSON.stringify({ message }) })).json();
      const [a, b] = ["a", "b"].map((id) => ({ id, claims: false }));
      assert.deepEqual([await poll(null, a), await poll(null, b)], [[[], "0"], [[], "0"]]);
      await submit("one");
      assert.deepEqual(await poll("0", b), [[], "0"]);
      assert.deepEqual(await poll("0", a), [["one"], "1"]);
      assert.deepEqual(await poll("0", b), [[], "1"]);
      await submit("two");
      later(59);
      assert.deepEqual(await poll("1", b), [[], "1"]);
      later(1);
      assert.deepEqual(await poll("1", b), [["two"], "2"]);
      assert.deepEqual(await poll("1", a), [[], "2"]);
      await submit("three");
      assert.deepEqual(await poll("2", { id: "a", claims: true }), [["three"], "3"]);
      assert.deepEqual(await poll("2", b), [[], "3"]);
    });

    it("starting the first session from now, until another claims the board", async () => {
      const { listen, hand, save } = open();
      await save();
      assert.deepEqual(await listen("a", null), { isReceiver: true, seq: 1 });
      assert.deepEqual(await listen("b", null), { isReceiver: false, seq: 1 });
      assert.deepEqual(await listen("b", 1, true), { isReceiver: true, seq: 1 });
      assert.deepEqual(await listen("a", 1), { isReceiver: false, seq: 1 });
      assert.deepEqual([await hand("a", 9), await hand("b", 9)], [false, true]);
      assert.deepEqual(await listen("a", 1), { isReceiver: false, seq: 9 });
    });

    it("skipping what the last session was handed, and keeping what it wasn't", async () => {
      const { listen, hand, save } = open();
      assert.deepEqual(await listen("a", 5), { isReceiver: true, seq: 5 });
      await hand("a", 7);
      assert.deepEqual(await listen("a", 5), { isReceiver: true, seq: 5 });
      assert.equal(await hand("a", 6), true);
      assert.deepEqual(await listen("b", 6, true), { isReceiver: true, seq: 7 });
      assert.deepEqual(await listen("a", 8, true), { isReceiver: true, seq: 8 });
      await save();
      assert.deepEqual(await listen("c", null, true), { isReceiver: true, seq: 7 });
    });

    it("until it has been silent for a minute", async () => {
      const { listen, later, save } = open();
      await listen("a", 0);
      await save();
      later(59);
      assert.deepEqual(await listen("b", null), { isReceiver: false, seq: 0 });
      later(1);
      assert.deepEqual(await listen("b", 0), { isReceiver: true, seq: 0 });
      later(90);
      assert.deepEqual(await listen("c", null), { isReceiver: true, seq: 1 });
      await save();
      later(90);
      assert.deepEqual(await listen("d", 9), { isReceiver: true, seq: 9 });
      assert.deepEqual(await listen("e", 9), { isReceiver: false, seq: 1 });
    });

    it("saving that a session still listens, but not on every poll", async () => {
      const { h, listen, hand, later, heardAt } = open();
      await listen("a", 0);
      later(14);
      const queries = vi.spyOn(h.sqlStorage.sql, "exec");
      await listen("a", 0);
      assert.deepEqual(queries.mock.calls.filter(([query]) => query.startsWith("INSERT")), []);
      assert.equal(heardAt(), 0);
      later(1);
      await listen("b", 0);
      assert.equal(heardAt(), 0);
      await listen("a", 0);
      assert.equal(heardAt(), 15);
      later(1);
      await hand("a", 0);
      assert.equal(heardAt(), 16);
      later(20);
      await listen("a", 0);
      assert.equal(heardAt(), 36);
    });

    it("forgetting it when the board is deleted", async () => {
      const { h } = open();
      const side = h.store.createBoard({ name: "Side" }).id;
      await h.store.eventSource.listenForReviews(side, { receiver: "a", seq: 9, claims: false });
      h.store.deleteBoard(side);
      assert.deepEqual([...h.sqlStorage.sql.exec("SELECT * FROM review_receivers")], []);
    });
  });

  it("replays reviews saved under their old event name as review.submitted", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const { id } = await (await h.req("/v1/marks", { method: "POST", body: "{}" })).json();
    await h.req("/v1/feedback/submit", { method: "POST", body: "{}" });
    h.sqlStorage.sql.exec("UPDATE board_events SET event = replace(event, 'review.submitted', 'feedback.submitted')");
    const [created, review] = h.store.replayEvents("main").events;
    assert.deepEqual([created.type, review.type, review.markIds], ["mark.created", "review.submitted", [id]]);
    const [latest] = h.store.recentFeed().items;
    assert.deepEqual([latest.type, latest.boardId, latest.boardName], ["review.submitted", "main", h.store.workspaceView().boards[0].name]);
    assert.deepEqual(h.store.replayEvents("main", 0, review.instance).events, []);
    assert.equal(h.store.replayEvents("main", 0, "someone@else").events.length, 2);
    assert.match(await (await h.req("/v1/stream")).text(), /^event: review\.submitted$/m);
  });

  it("keeps a retried batch intact and lets a fresh key explicitly resend an open mark", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const mark = async () => (await h.req("/v1/marks", { method: "POST", body: "{}" })).json();
    const submit = async (fields) => (await h.req("/v1/feedback/submit", { method: "POST", body: JSON.stringify(fields) })).json();
    const first = await mark();
    const batch = await submit({ idempotencyKey: "batch" });
    assert.deepEqual(batch.markIds, [first.id]);
    const second = await mark();
    assert.deepEqual(await submit({ idempotencyKey: "batch" }), batch);
    const resend = await submit({ idempotencyKey: "resend", markIds: [first.id] });
    assert.deepEqual(resend.markIds, [first.id]);
    assert.equal(resend.seq, second.seq + 1);
    const again = await submit({ idempotencyKey: "again", markIds: [first.id] });
    assert.deepEqual(again.markIds, [first.id]);
    assert.equal(again.seq, resend.seq + 1);
    assert.deepEqual((await submit({})).markIds, [second.id]);
  });

  it("accepts a 128-character feedback key and treats a null body as an implicit batch", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const submit = (headers) => h.req("/v1/feedback/submit", { method: "POST", body: "null", headers });
    const headers = { "Idempotency-Key": "x".repeat(128) };
    const { id } = await (await h.req("/v1/marks", { method: "POST", body: "{}" })).json();
    const first = await submit(headers);
    assert.equal(first.status, 200);
    const receipt = await first.json();
    assert.deepEqual(receipt.markIds, [id]);
    assert.deepEqual(await (await submit(headers)).json(), receipt);
    assert.equal((await submit()).status, 200);
  });

  it("rejects invalid feedback retry keys before committing a review", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    for (const idempotencyKey of ["", 42, ["key"], "x".repeat(129)]) {
      const body = JSON.stringify({ message: "First pass", idempotencyKey });
      const res = await h.req("/v1/feedback/submit", { method: "POST", body });
      assert.equal(res.status, 400);
      assert.deepEqual((await res.json()).error, { code: "bad_request", message: "invalid idempotency key" });
    }
    assert.deepEqual(h.broadcasts, []);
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

  it("keeps files that Cards on any Board still use when space runs out", async () => {
    const h = makeHarness({ budgetBytes: 12 });
    onTestFinished(() => h.sqlStorage.close());
    const upload = (byte) => h.assets.upload(new Uint8Array(6).fill(byte), "image/png");
    const side = h.store.createBoard({ name: "Side" }).id;
    const show = (board, id, url) =>
      h.req(`/v1/cards/${id}?board=${board}`, { method: "PUT", body: JSON.stringify({ kind: "html", title: id, content: `<img src="${url}">`, baseVersion: null, idempotencyKey: id }) });
    const readCards = vi.spyOn(h.store, "cardContents");
    const used = await upload(1);
    const unused = await upload(2);
    assert.equal(readCards.mock.calls.length, 0);
    assert.equal((await show(side, "photo", used.url)).status, 200);
    h.store.touchAssetIndex(used.name, 1);
    const next = await upload(3);
    assert.deepEqual([...h.bucket.map.keys()].toSorted(), [used.name, next.name].toSorted());
    assert.equal((await h.req(unused.url)).status, 404);
    assert.equal((await show("main", "photo2", next.url)).status, 200);
    await assert.rejects(upload(4), {
      status: 413, code: "payload_too_large", message: "the workspace asset budget of 12 bytes is held by assets cards still reference",
    });
    assert.deepEqual([...h.bucket.map.keys()].toSorted(), [used.name, next.name].toSorted());
  });

  it("takes the main server's upload types and still opens files it used to take", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const upload = (type, body) => h.req("/v1/assets", { method: "POST", headers: { "content-type": type }, body });
    const opened = async (url) => {
      const { headers } = await h.req(url);
      return [headers.get("content-type"), headers.get("content-disposition").split(";")[0]];
    };
    const accepted = {
      "application/jsonl": ["application/x-ndjson; charset=utf-8", "attachment"],
      "image/png": ["image/png", "inline"],
      "image/jpeg": ["image/jpeg", "inline"],
      "Text/Plain; charset=utf-8": ["text/plain; charset=utf-8", "attachment"],
    };
    for (const [type, served] of Object.entries(accepted)) {
      const reply = await upload(type, "{}");
      assert.equal(reply.status, 201, type);
      assert.deepEqual(await opened((await reply.json()).url), served);
    }
    for (const type of ["audio/mpeg", "text/markdown", "text/html"]) {
      await failure(upload(type, "x"), 400, "bad_request", `unsupported asset content-type: ${type}`);
    }
    for (const [name, served] of Object.entries({ "old.v1.mp3": ["audio/mpeg", "inline"], "old.wav": ["audio/wav", "inline"], "old.ogg": ["audio/ogg", "inline"], "old.md": ["text/markdown", "attachment"], "old.jpg": ["image/jpeg", "inline"] })) {
      await h.bucket.put(name, new Uint8Array([1]));
      assert.deepEqual(await opened(`/a/${name}`), served);
    }
  });

  it("caps an upload at 16 MB, or 64 MB for a video", async () => {
    const h = makeHarness({ budgetBytes: 100 * 1024 * 1024 });
    onTestFinished(() => h.sqlStorage.close());
    const tooBig = new Uint8Array(16 * 1024 * 1024 + 1);
    await assert.rejects(h.assets.upload(tooBig, "image/png"), { status: 413, code: "payload_too_large", message: "asset exceeds 16777216 byte limit" });
    assert.equal((await h.assets.upload(tooBig.subarray(1), "image/png")).bytes, tooBig.byteLength - 1);
    await assert.rejects(h.assets.upload(tooBig), { status: 400, message: "unsupported asset content-type: (empty)" });
    assert.equal((await h.assets.upload(tooBig, "video/mp4")).bytes, tooBig.byteLength);
  });

  it("answers 400 to an upload that isn't base64", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const upload = (dataBase64) => h.req("/v1/assets", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mimeType: "text/plain", dataBase64 }),
    });
    await failure(upload("not base64!"), 400, "bad_request", "dataBase64 is not valid base64");
    await assert.rejects(async () => h.assets.uploadEnvelope({}), { status: 400, message: "JSON asset upload requires dataBase64" });
    const saved = await (await upload("aGk=")).json();
    assert.equal(await (await h.req(saved.url)).text(), "hi");
  });

  it("saves raw JSON that isn't an upload envelope, and answers like the main server", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const upload = async (body) => (await h.req("/v1/assets", { method: "POST", headers: { "content-type": "Application/JSON; charset=utf-8" }, body })).json();
    for (const body of ['{"steps":[]}', "[1]", '{"dataBase64":7}', '{"dataBase64":"aGk=","contentType":7}', "{not json"]) {
      const saved = await upload(body);
      assert.deepEqual([saved.contentType, saved.mimeType, saved.bytes], ["application/json", "application/json", body.length]);
      assert.match(saved.url, /\.json$/);
      const file = await h.req(saved.url);
      assert.deepEqual([file.headers.get("content-type"), await file.text()], ["application/json; charset=utf-8", body]);
    }
    const sha256 = createHash("sha256").update("hi").digest("hex");
    const id = sha256.slice(0, 24);
    const file = { id, name: `${id}.txt`, url: `/a/${id}.txt`, contentType: "text/plain", mimeType: "text/plain", bytes: 2, sha256 };
    const envelope = JSON.stringify({ filename: "a.txt", dataBase64: "aGk=" });
    assert.deepEqual(await upload(envelope), { ...file, deduplicated: false });
    assert.deepEqual(await upload(envelope), { ...file, deduplicated: true });
    const text = await h.req("/v1/assets", { method: "POST", headers: { "content-type": "text/plain" }, body: envelope });
    assert.equal((await text.json()).bytes, envelope.length);
  });

  it("saves which version and values of a Card a Mark is about", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const send = (path, body, method = "POST") => h.req(path, { method, body: JSON.stringify(body) });
    const mark = async (body) => (await send("/v1/marks", body)).json();
    const state = ({ cardRev, view }) => ({ cardRev, view });
    for (const id of ["one", "two"]) await send(`/v1/cards/${id}`, { kind: "html", content: id }, "PUT");
    await send("/v1/cards/two", { kind: "html", content: "two, again" }, "PUT");
    const target = { cardId: "one", x: 0, y: 0, w: 10, h: 10 };
    const view = { rev: 1, props: { size: 3, tone: "warm", on: true } };
    const element = { selector: "h1", tag: "h1", textSnippet: "", outerHtmlSnippet: "" };

    assert.deepEqual(state(await mark({ target: { ...target, cardId: "two" } })), { cardRev: 2, view: undefined });
    assert.deepEqual(state(await mark({ target: { ...target, cardId: null }, view })), { cardRev: undefined, view: undefined });
    const picked = await mark({ target: { ...target, element: { ...element, view: { rev: 5, props: {} } } }, view });
    assert.deepEqual(state(picked), { cardRev: 5, view: undefined });
    const shown = await mark({ target, view });
    assert.deepEqual(state(shown), { cardRev: 1, view });
    const { marks } = h.store.listMarks("main", {});
    assert.deepEqual(state(marks.find(({ id }) => id === shown.id)), { cardRev: 1, view });
    const { submittedAt } = await (await send("/v1/feedback/submit", { markIds: [shown.id] })).json();
    assert.deepEqual(h.store.listMarks("main", {}).marks.map((item) => item.submittedAt).filter(Boolean), [submittedAt]);
    const [review] = h.store.replayEvents("main").events.filter(({ type }) => type === "review.submitted");
    assert.deepEqual(review.marks.map(state), [{ cardRev: 1, view }]);

    const edit = async (body) => state(await (await send(`/v1/marks/${shown.id}`, body, "PATCH")).json());
    assert.deepEqual(await edit({ text: "Wider", target: { ...target, w: 90 } }), { cardRev: 1, view });
    assert.deepEqual(await edit({ target: { ...target, element } }), { cardRev: 1, view: undefined });
    const repicked = { ...element, view: { rev: 7, props: {} } };
    assert.deepEqual(await edit({ target: { ...target, element: repicked } }), { cardRev: 7, view: undefined });
    assert.deepEqual(await edit({ target: { ...target, cardId: "two" } }), { cardRev: 2, view: undefined });
    assert.deepEqual(await edit({ target: { ...target, cardId: null } }), { cardRev: undefined, view: undefined });

    for (const bad of [null, { rev: 0, props: {} }]) await failure(send("/v1/marks", { target, view: bad }), 400, "bad_request", "invalid mark view");
    const component = { id: "button", rev: 3 };
    await failure(send("/v1/marks", { target, view: { ...view, component } }), 400, "bad_request", "Card one never showed these values of button v3.");
  });

  it("takes a JSON upload's type from contentType, mimeType or the file name", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const typeOf = async (body) => {
      const reply = await h.req("/v1/assets", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, dataBase64: "aGk=" }),
      });
      const { mimeType, error } = await reply.json();
      return mimeType ?? error.message;
    };
    assert.equal(await typeOf({ contentType: "image/png", mimeType: "text/csv", filename: "a.gif" }), "image/png");
    assert.equal(await typeOf({ mimeType: "text/csv", filename: "a.gif" }), "text/csv");
    assert.equal(await typeOf({ filename: "a.gif" }), "image/gif");
    assert.equal(await typeOf({}), "unsupported asset content-type: (empty)");
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upload_asset", arguments: { contentType: "image/webp", dataBase64: "aGk=" } } };
    const { result } = await (await h.req("/mcp", { method: "POST", body: JSON.stringify(call) })).json();
    assert.equal(JSON.parse(result.content[0].text).mimeType, "image/webp");
  });

  it("sends uploads with the main server's sandbox and private cache, whole, in part or refused", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const { url } = await h.assets.upload(new Uint8Array([1, 2, 3]), "image/png");
    const requests = { 200: {}, 206: { headers: { range: "bytes=0-1" } }, 416: { headers: { range: "bytes=9-" } } };
    for (const [status, init] of Object.entries({ ...requests, "200 HEAD": { method: "HEAD" } })) {
      const reply = await h.req(url, init);
      assert.equal(reply.status, parseInt(status, 10));
      assert.equal(reply.headers.get("content-security-policy"), "default-src 'none'; sandbox", status);
      assert.equal(reply.headers.get("cache-control"), "private, max-age=31536000, immutable", status);
    }
    const refused = await h.req(url, requests[416]);
    assert.deepEqual(["content-type", "content-range"].map((name) => refused.headers.get(name)), ["text/plain; charset=utf-8", "bytes */3"]);
    assert.equal(await refused.text(), "Range Not Satisfiable");
  });

  it("returns Mark text whole up to the limit of 8,000 characters", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const create = async (text) => (await h.req("/v1/marks", { method: "POST", body: JSON.stringify({ text }) })).json();
    const short = await create("Hi");
    assert.deepEqual([short.text, short.textTruncated], ["Hi", false]);
    const whole = await create("x".repeat(8000));
    assert.deepEqual([whole.text.length, whole.textTruncated], [8000, false]);
  });

  it("refuses longer text in Marks, edits, replies and review messages, and saves none of it", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const text = "x".repeat(8001);
    const { id } = await (await h.req("/v1/marks", { method: "POST", body: JSON.stringify({ text: "Hi" }) })).json();
    const { seq } = h.store.getBoardState("main");
    const refused = [
      ["POST", "/v1/marks", { text }],
      ["PATCH", `/v1/marks/${id}`, { text }],
      ["POST", `/v1/marks/${id}/reply`, { body: text }],
      ["POST", `/v1/marks/${id}/reply`, { reply: text }],
      ["POST", "/v1/feedback/submit", { message: text }],
    ];
    for (const [method, path, body] of refused) {
      await failure(h.req(path, { method, body: JSON.stringify(body) }), 400, "bad_request", "text is longer than 8,000 characters");
    }
    assert.equal(h.store.getBoardState("main").seq, seq);
    assert.equal((await h.req(`/v1/marks/${id}/reply`, { method: "POST", body: JSON.stringify({ body: text.slice(1) }) })).status, 200);
  });

  it("closes only the revoked agent's sockets, even alongside sockets without an attachment", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    onTestFinished(() => {
      h.sqlStorage.close();
      vi.unstubAllGlobals();
    });
    const instance = "agent@mac";
    const { userCode, enrollmentId } = h.store.enrollAgent(deviceRequest("agent"));
    const approval = await h.store.approveEnrollment(userCode, ["read"], "owner@cloudflare");
    assert.deepEqual(approval.scopes, ["read"]);
    const { token } = await h.store.pollEnrollment(enrollmentId);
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

  it("honors requested scopes until the deadline and rejects expired or unknown approvals", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    const clock = vi.spyOn(Date, "now");
    onTestFinished(() => {
      clock.mockRestore();
      h.sqlStorage.close();
    });
    const a = h.store.enrollAgent(deviceRequest("one"));
    const b = h.store.enrollAgent(deviceRequest("two"));
    const approve = async (code, scopes = ["read"]) => h.store.approveEnrollment(code, scopes, "owner@cloudflare");
    for (const scopes of [[], null, ["write"]]) await assert.rejects(approve(a.userCode, scopes), { status: 400 });
    clock.mockReturnValue(Date.parse(a.expiresAt) - 1);
    assert.deepEqual((await approve(a.userCode)).scopes, ["read"]);
    clock.mockReturnValue(Date.parse(b.expiresAt));
    for (const code of [b.userCode, undefined]) {
      await assert.rejects(approve(code), { status: 404, code: "not_found", message: "pending user code not found or expired" });
    }
    assert.deepEqual(h.store.pending(), []);
    assert.equal((await h.store.pollEnrollment(a.enrollmentId)).status, "expired");
    assert.equal((await h.store.pollEnrollment(b.enrollmentId)).status, "expired");
    assert.deepEqual(h.store.listGrants(), []);
  });

  it("delivers an approval once and never after a revoke, even when they overlap", async () => {
    const h = makeHarness({ allowEnrollment: "true" });
    onTestFinished(() => h.sqlStorage.close());
    const start = () => {
      const { userCode, enrollmentId } = h.store.enrollAgent(deviceRequest("claude"));
      h.store.approveEnrollment(userCode, ["read"], "owner@cloudflare");
      return enrollmentId;
    };
    const id = start();
    assert.deepEqual(h.store.listGrants(), []);
    const replies = await Promise.all([h.store.pollEnrollment(id), h.store.pollEnrollment(id)]);
    assert.deepEqual(replies.map((r) => r.status).sort(), ["approved", "claimed"]);
    const { token } = replies.find((r) => r.token);
    assert.equal((await h.store.verifyGrantToken(token)).instance, "claude@mac");

    const again = start();
    assert.equal((await h.store.verifyGrantToken(token)).instance, "claude@mac");
    // Keep the delivery in flight until the owner has revoked the identity.
    const gate = Promise.withResolvers();
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (...args) => {
      await gate.promise;
      return digest(...args);
    });
    onTestFinished(() => spy.mockRestore());
    const late = h.store.pollEnrollment(again);
    const revoke = await h.req("/auth/revoke", { method: "POST", body: JSON.stringify({ instance: "claude@mac" }) });
    assert.deepEqual(await revoke.json(), { revoked: true });
    gate.resolve();
    assert.deepEqual(await late, { status: "denied" });
    assert.deepEqual(h.store.listGrants(), []);
    assert.deepEqual(h.closedSockets, ["claude@mac"]);
  });

  it("replaces requests saved before approvals moved to collection and keeps grants", async () => {
    const sqlStorage = makeMemorySqlStorage();
    onTestFinished(() => sqlStorage.close());
    const token = (await createWorkspaceStorage(sqlStorage).issueGrant({ instance: "pi@vm" }, "owner@cloudflare")).token;
    sqlStorage.sql.exec("DROP TABLE auth_enrollments");
    sqlStorage.sql.exec("CREATE TABLE auth_enrollments (enrollment_id TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, instance TEXT NOT NULL, scopes TEXT NOT NULL, status TEXT NOT NULL, token TEXT, expires_at TEXT NOT NULL)");
    const store = createWorkspaceStorage(sqlStorage);
    assert.equal((await store.verifyGrantToken(token)).instance, "pi@vm");
    assert.ok(store.enrollAgent(deviceRequest("claude")).userCode);
  });

  it("names what is missing when it refuses to delete, connect, fork or revert", async () => {
    const h = makeHarness();
    onTestFinished(() => h.sqlStorage.close());
    const send = (method, path, body) => h.req(path, { method, body: JSON.stringify(body) });
    const save = (id, body) => send("PUT", `/v1/cards/${id}`, { kind: "md", content: id, ...body });
    const revert = (targetSha) => send("POST", "/v1/cards/revert", { cardId: "plan", targetSha });
    await save("other", { edges: [null, {}, { from: "x" }, { to: "x" }, { from: "plan", to: "other" }] });
    assert.deepEqual((await (await h.req("/v1/board")).json()).edges, [{ from: "plan", to: "other" }]);
    await save("plan");
    const [{ sha }] = h.store.cardHistory("main", "plan");
    await failure(revert("gone"), 404, "not_found", "revision gone not found for plan");
    assert.equal((await revert(sha)).status, 200);
    assert.equal(h.store.cardHistory("main", "plan")[0].message, `revert plan to ${sha.slice(0, 7)}`);
    assert.equal((await send("DELETE", "/v1/cards/plan")).status, 200);
    await failure(revert(sha), 404, "not_found", `revision ${sha} not found for plan`);
    await failure(send("DELETE", "/v1/cards/plan"), 404, "not_found", "card plan not found");
    await failure(send("POST", "/v1/edges", { from: "other", to: "plan" }), 404, "not_found", "card plan not found");
    for (const path of ["/x/v1/cards/other/fork", "/v1/cards/other/fork/x"]) {
      await failure(send("POST", path, {}), 404, "not_found", `route not found: POST ${path}`);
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
      assert.equal(retried.status, 200);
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
      const replier = { kind: "agent", instance: "claude@mac", scopes: new Set(["write", "edit"]) };
      const reader = { kind: "agent", instance: "codex@mac", scopes: new Set(["write", "edit"]) };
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
      const ticket = await enrollmentData(h, "request_access",deviceRequest("claude", ["read","write"]));
      assert.equal((await h.req("/auth/approve", {method:"POST",body:JSON.stringify({userCode:ticket.userCode,scopes:["read","write"]})})).status,200);
      const claim = () => enrollmentData(h,"claim_access",{enrollmentId:ticket.enrollmentId});
      const claim1 = await claim();
      assert.equal(claim1.status,"approved");
      assert.equal((await claim()).status,"claimed");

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
      const ticket = h.store.enrollAgent(deviceRequest("claude", ["read","write","edit"]));
      await h.store.approveEnrollment(ticket.userCode, ["read","write","edit"], "owner@cloudflare");
      const { token } = await h.store.pollEnrollment(ticket.enrollmentId);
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
      const opened = { event: "opened", board: "main", screen: "402x714@3", page: { doing: "idle", cards: 0, build: "a.js" } };
      assert.equal((await agent("POST", "/v1/browser-log", opened)).status, 403);
      const logged = vi.spyOn(console, "error");
      onTestFinished(() => logged.mockRestore());
      const accepted = await send("POST", "/v1/browser-log", opened);
      assert.deepEqual([accepted.status, await accepted.json()], [202, { logged: true }]);
      assert.match(String(logged.mock.calls[0]?.[0]), /^browser .*"event":"opened"/);
      const invalid = await send("POST", "/v1/browser-log", {});
      assert.deepEqual([invalid.status, await invalid.json()], [400, { error: { code: "bad_request", message: "invalid browser log entry" } }]);
      assert.equal((await send("POST", "/v1/browser-log", { ...opened, message: "x".repeat(20_000) })).status, 413);
      assert.deepEqual(h.workspaceBroadcasts.slice(-2).map((c) => [c.boardId, c.marksOnly]), [[board.id, false], [null, false]]);
    } finally {
      h.sqlStorage.close();
    }
  });
});

describe("Cloudflare access rules", () => {
  const ORIGIN = "https://draugh.example.workers.dev";
  const OWNER = "owner@cloudflare";
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  const setup = (options) => {
    const h = makeHarness(options);
    onTestFinished(() => h.sqlStorage.close());
    return h;
  };
  const worker = (h, path, init = {}, origin = ORIGIN) => handleWorkerRequest(new Request(origin + path, init), h.workerEnv);
  const storeFailure = (run, status, code, message) => assert.rejects(async () => run(), { status, code, message });

  async function setupAgents(options) {
    const h = setup(options);
    const agents = {};
    for (const [name, permissions] of Object.entries({ reader: {}, writer: { write: true }, editor: { edit: true } })) {
      const { token } = await h.store.issueGrant({ instance: `${name}@test`, ...permissions }, OWNER);
      agents[name] = (method, path, body, headers = {}) => h.req(path, {
        method, headers: { authorization: `Bearer ${token}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
      });
    }
    const owner = { kind: "human", instance: OWNER, scopes: new Set(["read", "write", "edit"]) };
    for (const id of ["one", "two"]) await h.store.putCard("main", id, { kind: "md", title: id, content: `# ${id}` }, owner);
    const { value: mark } = h.store.createMark("main", { text: "Look", target: { cardId: "one", x: 0, y: 0, w: 0, h: 0 } }, owner);
    const { value: note } = h.store.createMark("main", { text: "Note", target: { cardId: "one", x: 0, y: 0, w: 0, h: 0 } }, { kind: "agent", instance: "editor@test", scopes: new Set(["read", "write"]) });
    const project = h.store.createProject("Side");
    h.broadcasts.length = 0;
    return { h, owner, mark, note, project, ...agents };
  }

  it("requires edit to change existing work over HTTP", async () => {
    const { h, writer, editor, note, project } = await setupAgents();
    const routes = [
      ["PATCH", `/v1/projects/${project.id}`, { name: "Renamed" }],
      ["PATCH", "/v1/boards/main", { name: "Home" }],
      ["PATCH", "/v1/cards/one/frame", { x: 40 }],
      ["PATCH", `/v1/marks/${note.id}`, { text: "Changed" }],
      ["POST", `/v1/marks/${note.id}/resolve`, undefined],
      ["PATCH", "/v1/board/canvas", { upsertFrames: [{ id: "f", name: "Flow", x: 0, y: 0, w: 10, h: 10 }] }],
      ["POST", "/v1/canvas/primitives", { mode: "merge", primitives: [] }],
      ["POST", "/v1/edges", { from: "one", to: "two" }],
      ["DELETE", "/v1/edges", { from: "one", to: "two" }],
    ];
    const replies = {};
    for (const [method, path, body] of routes) {
      await failure(writer(method, path, body), 403, "forbidden", "missing required scope: edit");
      const reply = await editor(method, path, body);
      assert.equal(reply.status, 200, `${method} ${path}`);
      replies[`${method} ${path}`] = await reply.json();
      if (!/^\/v1\/(projects|boards|cards|marks)\//.test(path)) continue;
      for (const stray of [`/x${path}`, `${path}/x`]) await failure(editor(method, stray, body), 404, "not_found", `route not found: ${method} ${stray}`);
    }
    assert.equal(replies[`PATCH /v1/projects/${project.id}`].name, "Renamed");
    assert.equal(replies["PATCH /v1/boards/main"].name, "Home");
    const frame = replies["PATCH /v1/cards/one/frame"];
    assert.deepEqual(Object.keys(frame), ["id", "frame", "seq"]);
    assert.deepEqual([frame.id, frame.frame.x], ["one", 40]);
    assert.deepEqual(h.workspaceBroadcasts.map(({ caller, boardId, marksOnly }) => [caller.instance, boardId, marksOnly]), [
      ["editor@test", null, false], ["editor@test", "main", false], ["editor@test", "main", true],
    ]);
  });

  it("keeps the project that holds main until main moves out", async () => {
    const h = setup();
    const send = (method, path, body) => h.req(path, { method, body: JSON.stringify(body) });
    const { id } = await (await send("POST", "/v1/projects", { name: "Side" })).json();
    await send("POST", "/v1/boards", { projectId: id, name: "Extra" });
    await send("PATCH", "/v1/boards/main", { projectId: id });
    const before = h.store.workspaceView();
    await failure(send("PATCH", "/v1/boards/main", { projectId: "gone", name: "Lost" }), 404, "not_found", "project gone not found");
    await failure(send("DELETE", `/v1/projects/${id}`), 400, "bad_request", `Project ${id} holds board main; move it to another project first.`);
    assert.deepEqual(h.store.workspaceView(), before);
    await send("PATCH", "/v1/boards/main", { projectId: "default" });
    assert.equal((await send("DELETE", `/v1/projects/${id}`)).status, 200);
    const { projects, boards } = h.store.workspaceView();
    assert.deepEqual([projects.map((p) => p.id), boards.map((b) => [b.id, b.projectId])], [["default"], [["main", "default"]]]);
  });

  it("connects and disconnects cards over HTTP and MCP", async () => {
    const { h, editor } = await setupAgents();
    const edges = () => h.store.boardView("main").edges.length;
    const call = async (args) => (await editor("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "connect_cards", arguments: args } })).json();
    const pair = { from: "one", to: "two" };
    await editor("POST", "/v1/edges", pair);
    assert.equal(edges(), 1);
    await editor("DELETE", "/v1/edges", pair);
    assert.equal(edges(), 0);
    assert.ok((await call(pair)).result.content);
    assert.equal(edges(), 1);
    await call({ ...pair, disconnect: true });
    assert.equal(edges(), 0);
  });

  it("requires write to add cards and replies, and either permission for a card put", async () => {
    const { reader, writer, editor, mark } = await setupAgents();
    const card = { kind: "md", title: "New", content: "# New", baseVersion: null };
    await failure(reader("PUT", "/v1/cards/new", card), 403, "forbidden", "missing required scope: write-or-edit");
    await failure(editor("PUT", "/v1/cards/new", card), 403, "forbidden", "missing write scope");
    assert.equal((await writer("PUT", "/v1/cards/new", card)).status, 200);
    await failure(writer("PUT", "/v1/cards/one", { ...card, baseVersion: undefined }), 403, "forbidden", "missing edit scope");
    await failure(editor("POST", "/v1/cards/one/fork", { id: "fork" }), 403, "forbidden", "missing required scope: write");
    await failure(reader("POST", "/v1/feedback/submit", {}), 403, "forbidden", "missing required scope: write");
    const path = `/v1/marks/${mark.id}/reply`;
    await failure(editor("POST", path, { reply: "Done" }), 403, "forbidden", "missing required scope: write");
    for (const stray of [`/x${path}`, `${path}/x`]) await failure(writer("POST", stray, {}), 404, "not_found", `route not found: POST ${stray}`);
    const plain = await (await writer("POST", path, { status: "working" })).json();
    assert.equal(plain.id, mark.id);
    const wrapped = await (await writer("POST", path, { reply: "Done" }, { accept: "application/json" })).json();
    assert.deepEqual(Object.keys(wrapped), ["mark"]);
    assert.equal(wrapped.mark.id, mark.id);
  });

  it("does not check scopes for the owner's own card writes", async () => {
    const { h } = await setupAgents();
    const caller = { kind: "human", instance: OWNER, scopes: new Set() };
    assert.equal((await h.store.putCard("main", "own", { content: "x" }, caller)).view.id, "own");
  });

  it("lists marks and reads cards in the shape each client asks for", async () => {
    const { h, reader, owner, mark, note } = await setupAgents();
    h.store.resolveMark("main", note.id, owner);
    const seq = h.store.getBoardState("main").seq;
    const page = await (await reader("GET", "/v1/marks")).json();
    assert.deepEqual([page.marks.map((m) => m.id), page.seq, page.items], [[mark.id], seq, undefined]);
    const items = async (query) => (await reader("GET", `/v1/marks${query}`, undefined, { accept: "application/json" })).json();
    assert.deepEqual(Object.keys(await items("")), ["items", "nextSeq"]);
    assert.equal((await items("")).nextSeq, seq);
    assert.equal((await items("?status=all")).items.length, 2);
    assert.equal((await items("?status=all&limit=1")).items.length, 1);
    assert.equal((await items("?cardId=two")).items.length, 0);

    const raw = await reader("GET", "/v1/cards/one?raw=1");
    assert.equal(raw.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await raw.text(), "# one");
    for (const [path, headers] of [["/v1/cards/one", {}], ["/v1/cards/one?raw=1", { accept: "application/json" }], ["/v1/cards/one?raw=0", {}]]) {
      const reply = await (await reader("GET", path, undefined, headers)).json();
      assert.deepEqual([reply.id, reply.kind, reply.title, reply.content, reply.totalBytes, reply.truncated, reply.rawUrl], ["one", "md", "one", "# one", 5, false, "/v1/cards/one?raw=1"]);
    }
    await failure(reader("GET", "/v1/cards/none"), 404, "not_found", "card none not found");
    const { token } = await h.store.issueGrant({ instance: "blind@test" }, OWNER);
    h.sqlStorage.sql.exec("UPDATE auth_grants SET scopes = '[]' WHERE instance = 'blind@test'");
    for (const path of ["/v1/marks", "/guide"])
      await failure(h.req(path, { headers: { authorization: `Bearer ${token}` } }), 403, "forbidden", "missing required scope: read");
  });

  it("pages changed marks over HTTP and resumes from a sequence or cursor", async () => {
    const { h, reader, owner, mark, note } = await setupAgents();
    const list = async (query) => (await reader("GET", `/v1/marks?${query}`, undefined, { accept: "application/json" })).json();
    const first = await list("limit=1&cursor=");
    assert.deepEqual(first.items.map((m) => m.id), [mark.id]);
    assert.equal(first.nextCursor, Buffer.from(`${mark.seq}\0${mark.id}`).toString("base64url"));
    assert.equal(first.nextSeq, mark.seq);
    assert.deepEqual(await list("limit=1"), { items: [mark], nextSeq: mark.seq });
    assert.deepEqual(await list(`since=${mark.seq}`), { items: [note], nextSeq: note.seq });
    const last = { items: [note], nextSeq: note.seq, nextCursor: null };
    assert.deepEqual(await list(`cursor=${first.nextCursor}`), last);
    assert.deepEqual(await list(`cursor=${Buffer.from(String(mark.seq)).toString("base64url")}`), last);
    assert.deepEqual(await list(`cursor=&since=${mark.seq}`), last);
    assert.deepEqual(await list("cursor=&authorKind=agent&cardId=one"), last);
    await failure(reader("GET", "/v1/marks?cursor=bad!"), 400, "bad_request", "invalid pagination cursor");
    await failure(reader("GET", "/v1/marks?since=-1"), 400, "bad_request", "invalid marks query");

    const { value: updated } = h.store.updateMark("main", mark.id, { text: "Changed" }, owner);
    assert.deepEqual(await list(`since=${last.nextSeq}`), { items: [updated], nextSeq: updated.seq });
  });

  it("walks detached marks in numeric ID order across Worker HTTP and MCP", async () => {
    const { h, reader, owner } = await setupAgents();
    for (let i = 3; i <= 10; i++) h.store.createMark("main", { text: String(i), cardId: "one" }, owner);
    const { value: deletion } = h.store.deleteCard("main", "one", owner);
    const list = async (args) => {
      const params = { name: "list_marks", arguments: { authorKind: "human", limit: 8, ...args } };
      const { result } = await (await reader("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params })).json();
      return JSON.parse(result.content[0].text);
    };
    const legacy = await list({});
    assert.deepEqual(Object.keys(legacy), ["marks", "seq", "truncated"]);
    assert.deepEqual(legacy.marks.map((m) => m.id), ["m1", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"]);
    assert.equal(legacy.truncated, false);

    const first = await list({ cursor: "" });
    assert.deepEqual(first.marks, legacy.marks.slice(0, 8));
    assert.equal(first.nextSeq, deletion.seq - 1);
    assert.equal(first.truncated, true);
    const { value: edited } = h.store.updateMark("main", "m9", { text: "Changed" }, owner);
    const second = await (await reader("GET", `/v1/marks?authorKind=human&limit=1&cursor=${first.nextCursor}`)).json();
    assert.deepEqual(second.marks.map((m) => m.id), ["m10"]);
    assert.equal(second.nextSeq, deletion.seq);
    const last = await list({ cursor: second.nextCursor });
    assert.deepEqual(last, { marks: [edited], seq: edited.seq, truncated: false, nextSeq: edited.seq, nextCursor: null });
    assert.deepEqual((await list({ since: deletion.seq })).marks, [edited]);
  });

  it("applies the same permissions to MCP tools", async () => {
    const { h, owner, reader, writer, editor, note } = await setupAgents();
    const call = async (agent, name, args = {}) => (await (await agent("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json()).result;
    const data = async (...args) => {
      const reply = await call(...args);
      assert.equal(reply.isError, undefined, reply.content[0].text);
      assert.equal(reply.structuredContent, undefined);
      return JSON.parse(reply.content[0].text);
    };
    await h.store.putCard("main", "one", { kind: "md", title: "one", content: "# newer" }, owner);
    const [, first] = h.store.cardHistory("main", "one");
    h.workspaceBroadcasts.length = 0;
    const tools = [
      ["place_card", { id: "one", x: 80 }, (r) => assert.equal(r.frame.x, 80)],
      ["revert_card", { cardId: "one", targetSha: first.sha }, (r) => assert.equal(r.id, "one")],
      ["update_note", { id: note.id, text: "Changed" }, (r) => assert.equal(r.id, note.id)],
      ["resolve_note", { id: note.id }, (r) => assert.equal(r.status, "resolved")],
      ["canvas_draw", { mode: "merge", primitives: [] }, (r) => assert.ok(r)],
      ["mutate_canvas", { upsertFrames: [] }, (r) => assert.ok(r)],
      ["settle_board", { boardId: "main", settled: true }, (r) => assert.equal(r.settled, true)],
    ];
    for (const [name, args, check] of tools) {
      assert.deepEqual(await call(writer, name, args), { isError: true, content: [{ type: "text", text: "caller lacks required scope: edit" }] });
      check(await data(editor, name, args));
    }
    assert.deepEqual(h.workspaceBroadcasts.map((b) => b.marksOnly), [true, false]);
    assert.equal((await call(reader, "write_card", { id: "new" })).content[0].text, "caller lacks required scope: write-or-edit");
    assert.equal((await data(writer, "write_card", { id: "new", content: "x" })).id, "new");
    assert.equal(h.workspaceBroadcasts.at(-1).marksOnly, false);
    assert.equal((await call(reader, "sync_trace", { steps: [] })).content[0].text, "caller lacks required scope: write-or-edit");
    assert.equal((await data(writer, "sync_trace", { steps: [{ title: "Plan" }] })).count, 1);

    assert.equal((await call(reader, "get_identity", { extra: 1 })).content[0].text, "Invalid arguments for get_identity");
    const { result } = await (await reader("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
    const guide = result.tools.find((t) => t.name === "get_design_guide");
    assert.match(guide.description, /before publishing.*house style changes/);
    const listMarks = result.tools.find((t) => t.name === "list_marks");
    assert.match(listMarks.description, /nextCursor.*nextSeq/);
    const fields = listMarks.inputSchema.properties;
    assert.deepEqual(fields.status, { type: "string", enum: ["open", "resolved", "all"] });
    assert.deepEqual(fields.authorKind, { type: "string", enum: ["human", "agent"] });
    assert.deepEqual(fields.since, { type: "integer", minimum: 0 });
    assert.deepEqual([fields.cursor.type, fields.board.type, fields.cardId.type], ["string", "string", "string"]);
    assert.equal(fields.limit.type, "integer");
    assert.match(fields.limit.description, /ties/);
    assert.deepEqual(result.tools.find((t) => t.name === "get_identity"), {
      name: "get_identity",
      description: "Check this connection’s authenticated Draugh instance, caller kind and granted scopes before acting.",
      inputSchema: { type: "object", additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    });
  });

  it("appends anonymous trace steps with write and replaces a named source with edit", async () => {
    const { reader, writer, editor } = await setupAgents();
    await failure(reader("POST", "/v1/trace", { steps: [] }), 403, "forbidden", "missing required scope: write-or-edit");
    await failure(writer("POST", "/v1/trace", { source: "ci", steps: [] }), 403, "forbidden", "missing required scope: edit");
    await failure(editor("POST", "/v1/trace", { steps: [] }), 403, "forbidden", "missing required scope: write");
    await writer("POST", "/v1/trace", { steps: [{ title: "a" }] });
    await editor("POST", "/v1/trace", { source: "ci", steps: [{ title: "b" }] });
    await editor("POST", "/v1/trace", { source: "ci", steps: [{ title: "c" }] });
    const { steps } = await (await writer("POST", "/v1/trace", { steps: [{ title: "d" }] })).json();
    assert.deepEqual(steps, [{ title: "a" }, { title: "c", source: "ci" }, { title: "d" }]);
  });

  it("reports the signed-in owner and turns OAuth on only with its secret", async () => {
    const off = setup();
    const on = setup({ oauthSecret: "s".repeat(40) });
    const me = async (h, headers) => (await h.req("/auth/me", { headers })).json();
    const owner = { instance: OWNER, kind: "human", scopes: ["read", "write", "edit", "admin", "webhooks"], provider: "cloudflare" };
    assert.deepEqual(await me(off), owner);
    assert.deepEqual(await me(on), { ...owner, oauth: true });
    const { token } = await on.store.issueGrant({ instance: "codex@test" }, OWNER);
    const agent = { authorization: `Bearer ${token}` };
    assert.deepEqual(await me(on, agent), { instance: "codex@test", kind: "agent", scopes: ["read"], provider: "token" });

    const review = (h, headers, body = "{}") => h.req("/auth/oauth", { method: "POST", headers, body });
    const type = { "content-type": "application/json; charset=utf-8" };
    await failure(review(off, type), 404, "not_found", "OAuth disabled");
    assert.equal((await review(on, { ...type, ...agent })).status, 403);
    for (const headers of [{ ...type, origin: "https://other.example" }, { "content-type": "text/plain" }])
      await failure(review(on, headers), 403, "forbidden", "Expected same-origin JSON");
    await failure(review(on, {}, new Uint8Array([123, 125])), 403, "forbidden", "Expected same-origin JSON");
    for (const headers of [type, { ...type, origin: ORIGIN }]) {
      const reply = await review(on, headers);
      assert.deepEqual([reply.status, await reply.json()], [400, { error: "invalid_request" }]);
    }
  });

  it("answers anonymous requests by route and public-read setting", async () => {
    const anonymous = (h, path, init) => h.router(new Request(ORIGIN + path, init));
    const h = setup({ oauthSecret: "s".repeat(32), allowEnrollment: "true" });
    await failure(anonymous(h, "/v1/board"), 401, "unauthorized", "missing bearer token or session cookie");
    await failure(anonymous(h, "/mcp", { method: "POST" }), 401, "unauthorized", "MCP authentication required");
    await failure(anonymous(setup(), "/mcp/enroll", { method: "POST" }), 401, "unauthorized", "MCP enrollment disabled");
    const open = setup({ publicRead: "full" });
    assert.equal((await anonymous(open, "/v1/board")).status, 200);
    assert.equal((await anonymous(open, "/auth/me")).status, 401);
    assert.equal((await h.req("/s/none", { method: "HEAD" })).status, (await h.req("/s/none")).status);
    for (const path of ["/internal/verify-token", "/mcp/enroll"]) await failure(h.req(path), 404, "not_found", `route not found: GET ${path}`);
    const verify = async (token) => {
      const reply = await h.req("/internal/verify-token", { method: "POST", body: JSON.stringify({ token }) });
      return [reply.status, await reply.json()];
    };
    assert.deepEqual(await verify(h.ownerToken), [200, { valid: true, kind: "human", instance: OWNER }]);
    assert.deepEqual(await verify("wrong"), [401, { valid: false }]);

    const enroll = (body) => anonymous(h, "/mcp/enroll", { method: "POST", body });
    const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    assert.equal((await enroll(ping.padEnd(16384))).status, 200);
    await failure(enroll(ping.padEnd(16385)), 413, "bad_request", "Request too large");
    const notified = await enroll(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    assert.deepEqual([notified.status, await notified.text()], [202, ""]);
  });

  it("refuses a bad token on a public Worker but lets a stale cookie read as anonymous", async () => {
    for (const publicRead of ["board", "full"]) {
      const h = setup({ publicRead });
      const read = (headers) => worker(h, "/v1/board", { headers });
      await failure(read({ authorization: "Bearer revoked" }), 401, "unauthorized", "missing bearer token or session cookie");
      for (const headers of [{ cookie: "draugh_key=stale" }, { authorization: "Basic bearer x" }]) assert.equal((await read(headers)).status, 200);
      assert.equal((await read({ authorization: `Bearer ${h.ownerToken}` })).status, 200);
      assert.equal((await read()).status, 200);
    }
  });

  it("shows anonymous visitors only the routes the main server opens in board mode", async () => {
    const statuses = async (publicRead, paths, init) => {
      const { h } = await setupAgents({ publicRead });
      const { name } = await h.assets.upload(new Uint8Array([1]), "image/png");
      const replies = paths.map((path) => h.router(new Request(ORIGIN + path.replace("ASSET", name), init)));
      return (await Promise.all(replies)).map((res, i) => `${paths[i]} ${res.status}`);
    };
    const all = (paths, status) => paths.map((path) => `${path} ${status}`);
    const shown = ["/v1/board", "/v1/cards/one", "/v1/stream", "/a/ASSET", "/p/one", "/s/one"];
    const hidden = [
      "/v1/workspace", "/v1/cards/one/history", "/v1/cards/one/markdown", "/v1/feed", "/v1/marks",
      "/v1/board/history", "/v1/trace", "/health", "/guide", "/llms.txt", "/setup", "/mcp",
    ];
    assert.deepEqual(await statuses("board", shown), all(shown, 200));
    assert.deepEqual(await statuses("board", hidden), all(hidden, 401));
    assert.deepEqual(await statuses("board", ["/x/s/one", "/s/one/more"]), ["/x/s/one 401", "/s/one/more 401"]);
    assert.deepEqual(await statuses("board", ["/a/ASSET", "/s/one"], { method: "HEAD" }), all(["/a/ASSET", "/s/one"], 200));
    assert.deepEqual(await statuses("board", shown, { method: "DELETE" }), all(shown, 401));
    assert.deepEqual(await statuses("off", [...shown, ...hidden]), all([...shown, ...hidden], 401));
    const readable = [...shown, ...hidden.slice(0, -1)];
    assert.deepEqual(await statuses("full", readable), all(readable, 200));
  });

  it("closes an identity's sockets only when its token changes", async () => {
    const h = setup({ allowEnrollment: "true" });
    const issue = async (body) => h.req("/auth/grants", { method: "POST", body: JSON.stringify(body) });
    const { token } = await (await issue({ instance: "http@only", apiOnly: true })).json();
    assert.deepEqual(h.closedSockets, ["http@only"]);
    await failure(h.req("/mcp", { method: "POST", body: "{}", headers: { authorization: `Bearer ${token}` } }), 403, "forbidden", "This token is for the HTTP API only");
    const { enrollmentId } = await enrollmentData(h, "request_access", deviceRequest("codex"));
    assert.equal((await enrollmentData(h, "claim_access", { enrollmentId })).status, "pending");
    assert.deepEqual(h.closedSockets, ["http@only"]);
  });

  it("bounds the enrollment queue and expires requests", async () => {
    const h = setup();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    onTestFinished(() => clock.mockRestore());
    const { store } = h;
    const invalid = [400, "bad_request", "invalid enrollment identity, host or scopes"];
    await storeFailure(() => store.enrollAgent({ name: "codex" }), ...invalid);
    await storeFailure(() => store.enrollAgent({ ...deviceRequest("codex"), host: "h".repeat(256) }), ...invalid);
    const first = store.enrollAgent({ ...deviceRequest("codex"), host: "h".repeat(255) });
    assert.equal(first.approveUrl, `/login?code=${first.userCode}`);
    await storeFailure(() => store.enrollAgent(deviceRequest("codex")), 409, "conflict", "already pending");
    assert.equal(createWorkspaceStorage(h.sqlStorage).pending().length, 1);
    for (let i = 1; i < 64; i++) store.enrollAgent(deviceRequest(`bot${i}`));
    await storeFailure(() => store.enrollAgent(deviceRequest("extra")), 503, "unavailable", "too many pending enrollments");
    h.sqlStorage.sql.exec("INSERT INTO auth_enrollments (enrollment_id, user_code, instance, scopes, host, status, expires_at) SELECT 'over', 'over', 'over@mac', scopes, host, status, expires_at FROM auth_enrollments LIMIT 1");
    await storeFailure(() => store.enrollAgent(deviceRequest("extra")), 503, "unavailable", "too many pending enrollments");
    await storeFailure(() => store.pollEnrollment("none"), 404, "not_found", "enrollment not found");
    assert.deepEqual(await store.pollEnrollment(first.enrollmentId), { status: "pending" });
    for (const later of [600000, 600001]) {
      clock.mockReturnValue(now + later);
      assert.deepEqual(await store.pollEnrollment(first.enrollmentId), { status: "expired" });
    }
    assert.ok(store.enrollAgent(deviceRequest("codex")).userCode);
  });

  it("lets only the latest approval for an identity be collected", async () => {
    const { store } = setup();
    const approve = () => {
      const ticket = store.enrollAgent(deviceRequest("codex"));
      store.approveEnrollment(ticket.userCode, ["read"], OWNER);
      return ticket.enrollmentId;
    };
    const first = approve();
    const second = approve();
    assert.deepEqual(await store.pollEnrollment(first), { status: "denied" });
    store.approveOAuth("oauth:key", { instance: "codex@mac" }, OWNER);
    assert.deepEqual(await store.pollEnrollment(second), { status: "denied" });
    const { token } = await store.pollEnrollment("oauth:key");
    assert.equal(await store.verifyGrantToken(token), null);
    assert.equal((await store.verifyGrantToken(token, true)).instance, "codex@mac");
    const ticket = store.enrollAgent(deviceRequest("pi"));
    await storeFailure(() => store.approveEnrollment(ticket.userCode, ["read", "edit"], OWNER), 400, "bad_request", "Reserved identity or invalid requested scopes");
    assert.equal(store.revokeGrant("nobody@mac"), false);
    assert.equal(store.revokeGrant("pi@mac"), true);
    assert.equal(store.revokeGrant("codex@mac"), true);
  });

  it("rejects malformed, reserved and stale token requests", async () => {
    const { store } = setup();
    const malformed = [400, "bad_request", "Invalid agent token request"];
    for (const body of [undefined, {}, { instance: "codex@mac", remoteMcp: true }]) await storeFailure(() => store.issueGrant(body, OWNER), ...malformed);
    await storeFailure(() => store.issueGrant({ instance: OWNER }, OWNER), 409, "conflict", "Reserved identity or grant changed. Refresh before replacing.");
    await store.issueGrant({ instance: "http@only", apiOnly: true }, OWNER);
    await store.issueGrant({ instance: "codex@mac" }, OWNER);
    const listed = Object.fromEntries(store.listGrants().map((g) => [g.instance, g]));
    assert.equal(listed["http@only"].apiOnly, true);
    assert.ok(!("apiOnly" in listed["codex@mac"]));
  });

  it("matches a card version only as one exact string", async () => {
    const { h, owner } = await setupAgents();
    const put = (baseVersion) => h.store.putCard("main", "one", { content: "# next", baseVersion }, owner);
    const digest = sha("# one");
    await storeFailure(() => put([digest]), 409, "conflict", "stale baseVersion");
    assert.ok(await put(digest));
    const row = [...h.sqlStorage.sql.exec("SELECT state FROM boards WHERE board_id = ?", "main")][0];
    const state = JSON.parse(row.state);
    state.cards.find((c) => c.id === "one").baseVersion = `${digest}0`;
    h.sqlStorage.sql.exec("UPDATE boards SET state = ? WHERE board_id = ?", JSON.stringify(state), "main");
    assert.equal(h.store.getCard("main", "one").baseVersion, `${digest}0`);
  });

  it("saves, draws and lists every palette", async () => {
    const h = setup();
    const set = (palette) => h.req("/v1/palette", { method: "PUT", body: JSON.stringify({ palette }) });
    const draw = (palette) => renderSandboxHtml({ id: "one", kind: "md", content: "# One" }, palette, ORIGIN);
    for (const palette of ["light", "peach", "black", "night", "claude"]) {
      assert.equal((await set(palette)).status, 200);
      assert.equal(h.store.workspaceView().palette, palette);
      assert.ok(draw(palette).startsWith(`<!doctype html><html data-palette="${palette}">`));
    }
    assert.match(draw("claude"), /--desk-ground:var\(--ground-claude\)/);
    assert.equal(draw("neon"), draw("night"));
    await failure(set("neon"), 400, "bad_request", "invalid palette: neon");

    const list = await h.req("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const { result } = await list.json();
    assert.deepEqual(result.tools.find((tool) => tool.name === "set_palette"), {
      name: "set_palette",
      description: "Switch board palette (light | peach | black | night | claude).",
      inputSchema: { type: "object", required: ["palette"], properties: { palette: { type: "string" }, board: { type: "string" } } },
    });
    assert.match(await (await h.req("/guide")).text(), /Light, Cream Peach, Black, Night, and Claude/);
  });

  it("puts the saved house style in the MCP guide and only points to it on the open one", async () => {
    const h = setup();
    const mcp = async (name, args) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      return JSON.stringify(await (await h.req("/mcp", { method: "POST", body })).json());
    };
    assert.match(await mcp("get_design_guide", {}), /It starts empty/);
    await mcp("write_card", { id: "design-guide", kind: "md", title: "House style", content: "Warm and dense.", baseVersion: null, idempotencyKey: "style" });
    assert.match(await mcp("get_design_guide", {}), /> Warm and dense\./);
    const open = await (await h.req("/guide")).text();
    assert.match(open, /cards\/design-guide/);
    assert.doesNotMatch(open, /Warm and dense/);
  });

  it("requires the latest guide for agent writes through HTTP and MCP", async () => {
    const h = setup({ publicRead: "full" });
    const grant = await h.req("/auth/grants", { method: "POST", body: JSON.stringify({ instance: "writer@test", write: true, edit: true }) });
    const { token } = await grant.json();
    const headers = { authorization: "Bearer " + token };
    const put = (id, content, auth) => h.req("/v1/cards/" + id, { method: "PUT", headers: auth, body: JSON.stringify({ kind: "md", content }) });
    const mcp = async (name, args) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      return (await (await h.req("/mcp", { method: "POST", headers, body })).json()).result;
    };
    assert.equal((await put("design-guide", "Warm and dense.")).status, 200);
    assert.equal((await put("owner", "Human draft")).status, 200);
    for (const auth of [{}, { cookie: "draugh_key=" + token }, { cookie: "draugh_key=" + token, authorization: "Basic bearer x" }]) {
      const open = await worker(h, "/guide", { headers: auth });
      assert.equal(open.status, 200);
      assert.doesNotMatch(await open.text(), /Warm and dense/);
    }
    const blocked = await put("first", "One", headers);
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, "forbidden");
    assert.match((await mcp("get_design_guide", {})).content[0].text, /Warm and dense/);
    assert.equal((await put("first", "One", headers)).status, 200);
    assert.equal((await put("design-guide", "Formal.", headers)).status, 200);
    const draw = () => mcp("canvas_draw", { action: "clear" });
    assert.match((await draw()).content[0].text, /get_design_guide/);
    const guide = await h.req("/guide", { headers });
    assert.equal(guide.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(guide.headers.get("cache-control"), "no-store");
    assert.match(await guide.text(), /> Formal\./);
    assert.equal((await draw()).isError, undefined);
  });

  it("serves agent guides from the backend and the sign-in page elsewhere", async () => {
    const h = setup();
    const owner = { authorization: `Bearer ${h.ownerToken}` };
    for (const path of ["/guide", "/llms.txt", "/setup"]) assert.doesNotMatch(await (await worker(h, path, { headers: owner })).text(), /<html/);
    const app = await worker(h, "/", { headers: owner });
    assert.equal(app.headers.get("x-frame-options"), "DENY");
    assert.match(await app.text(), /draugh-login/);
    assert.match(await (await worker(setup({ publicRead: "board" }), "/")).text(), /<head><script>/);

    const page = await worker(h, "/");
    assert.equal(page.status, 401);
    assert.deepEqual(Object.fromEntries(page.headers), {
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    });
    const html = await page.text();
    assert.doesNotMatch(html, /alert|fallow/);
    const wrong = await (await worker(h, "/?key=wrong")).text();
    assert.equal(wrong.replace('<p role="alert">That key didn’t work. Check your key and try again.</p>', ""), html);
    assert.notEqual(wrong, html);
  });

  it("lets the browser keep hashed /assets/ files and revalidate everything else", async () => {
    const h = setup();
    const replies = {
      "/assets/app-1a2b.js": () => new Response("js", { headers: { "content-type": "text/javascript", "cache-control": "public, max-age=0, must-revalidate", etag: '"1a2b"' } }),
      "/assets/app-old.js": () => new Response(null, { status: 304, headers: { "cache-control": "public, max-age=0, must-revalidate", etag: '"old"' } }),
      "/assets/gone.js": () => new Response("<!doctype html><html><head></head><body>app</body></html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
      "/assets/missing.js": () => new Response("Not found", { status: 404, headers: { "cache-control": "public, max-age=0, must-revalidate" } }),
      "/favicon.svg": () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=0, must-revalidate" } }),
    };
    h.workerEnv.ASSETS = { fetch: async (request) => replies[new URL(request.url).pathname]() };
    const owner = { headers: { authorization: `Bearer ${h.ownerToken}` } };
    const cacheOf = async (path) => {
      const res = await worker(h, path, owner);
      return [res.status, res.headers.get("cache-control")];
    };
    assert.deepEqual(await cacheOf("/assets/app-1a2b.js"), [200, "private, max-age=31536000, immutable"]);
    assert.deepEqual(await cacheOf("/assets/app-old.js"), [304, "private, max-age=31536000, immutable"]);
    assert.deepEqual(await cacheOf("/assets/gone.js"), [200, "no-store"]);
    assert.deepEqual(await cacheOf("/assets/missing.js"), [404, "public, max-age=0, must-revalidate"]);
    assert.deepEqual(await cacheOf("/favicon.svg"), [200, "public, max-age=0, must-revalidate"]);
    assert.equal((await worker(h, "/assets/app-1a2b.js")).status, 401);
  });

  it("signs the owner in and out with a cookie scoped to the connection", async () => {
    const h = setup();
    const key = `key=${h.ownerToken}`;
    const form = { "content-type": "application/x-www-form-urlencoded" };
    for (const [origin, secure] of [[ORIGIN, "; Secure"], ["http://localhost:8787", ""]]) {
      const signedIn = await worker(h, "/", { method: "POST", headers: form, body: key }, origin);
      assert.equal(signedIn.status, 302);
      assert.equal(signedIn.headers.get("set-cookie"), `draugh_key=${h.ownerToken}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`);
      const out = await worker(h, "/auth/logout", { method: "POST" }, origin);
      assert.equal(out.headers.get("set-cookie"), `draugh_key=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
      assert.equal(out.headers.get("cache-control"), "no-store");
      assert.deepEqual(await out.json(), { signedOut: true });
    }
    assert.equal((await worker(h, "/auth/logout")).headers.get("set-cookie"), null);
    for (const init of [{ headers: form, body: "other=1" }, { headers: { "content-type": "text/plain" }, body: key }, { body: new TextEncoder().encode(key) }])
      assert.equal((await worker(h, "/", { method: "POST", ...init })).status, 401);
    const other = { origin: "https://other.example" };
    const refused = await worker(h, "/v1/boards", { method: "POST", headers: other, body: "{}" });
    assert.deepEqual([refused.status, await refused.text()], [403, "Cross-origin request denied"]);
    const bearer = { ...other, authorization: `Bearer ${h.ownerToken}` };
    assert.equal((await worker(h, "/v1/boards", { method: "POST", headers: bearer, body: JSON.stringify({ name: "Side" }) })).status, 201);
  });
});
