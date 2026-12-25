import { createHash, createHmac } from "node:crypto";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Caller } from "../../domain/api.ts";
import { InstanceId } from "../../domain/board-ids.ts";
import { AGENT_SCOPES } from "../../domain/permissions.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import { oauthChallenge, publicOAuth, reviewOAuth } from "./oauth.ts";

type Host = Pick<AuthHandlers, "approveOAuth" | "pollEnrollment">;
const issuer = "https://draugh.test";
const config = { resource: `${issuer}/mcp`, approvalBase: "https://app.test/base", secret: "s".repeat(32) };
const iid = Schema.decodeSync(InstanceId);
const owner: Caller = { kind: "human", instance: iid("owner@app"), scopes: new Set(AGENT_SCOPES) };
const JSON_TYPE = "application/json";
const FORM_TYPE = "application/x-www-form-urlencoded";
const redirect = "https://client.test/return?from=draugh";
const verifier = "v".repeat(43);
const challengeOf = (text: string) => createHash("sha256").update(text).digest("base64url");

const makeHost = () => {
  const approved: Array<Parameters<Host["approveOAuth"]>> = [];
  const host: Host = {
    approveOAuth: async (...args) => void approved.push(args),
    pollEnrollment: async (id) => {
      const found = approved.find(([key]) => key === id);
      if (!found) throw new Error("not found");
      return { status: "approved", token: "tok", instance: found[1].instance, scopes: ["read", "write"] };
    },
  };
  return { approved, host };
};

const send = (
  method: string,
  path: string,
  body = "",
  type = "",
  host: Pick<Host, "pollEnrollment"> = makeHost().host,
) => publicOAuth(config, host, method, new URL(path, issuer), type, body);
const failed = async (reply: Response | Promise<Response>, error: string) => {
  const response = await reply;
  expect([response.status, await response.json()]).toEqual([400, { error }]);
};
const register = (data: object) => send("POST", "/oauth/register", JSON.stringify(data), JSON_TYPE);
const clientId = async (uri = redirect, extra = {}): Promise<string> =>
  (await (await register({ redirect_uris: [uri], ...extra })).json()).client_id;
const query = (client_id: string, extra: Record<string, string> = {}) => ({
  client_id,
  redirect_uri: redirect,
  response_type: "code",
  code_challenge_method: "S256",
  code_challenge: challengeOf(verifier),
  ...extra,
});
const authorize = (params: Record<string, string>, extra = "") =>
  send("GET", `/oauth/authorize?${new URLSearchParams(params)}${extra}`);
const consentFor = async (extra: Record<string, string> = {}, client = {}) => {
  const reply = await authorize(query(await clientId(redirect, client), extra));
  expect(reply.status).toBe(302);
  const location = new URL(reply.headers.get("location")!);
  expect(location.origin + location.pathname).toBe("https://app.test/base/login");
  return location.searchParams.get("oauth")!;
};
const review = (body: unknown, { host = makeHost().host, caller = owner, settings = config } = {}) =>
  reviewOAuth(settings, host, caller, body);

afterEach(() => vi.useRealTimers());

describe("adapters/auth/oauth", () => {
  it("publishes discovery metadata and refuses other methods and content types", async () => {
    const resource = {
      resource: config.resource,
      authorization_servers: [issuer],
      scopes_supported: AGENT_SCOPES,
      bearer_methods_supported: ["header"],
    };
    expect(await (await send("GET", "/.well-known/oauth-protected-resource/mcp")).json()).toEqual(resource);
    expect(await (await send("GET", "/.well-known/oauth-protected-resource")).json()).toEqual(resource);
    expect(await (await send("GET", "/.well-known/oauth-authorization-server")).json()).toEqual({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: AGENT_SCOPES,
    });
    expect(oauthChallenge(config.resource)).toBe(
      `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect((await send("DELETE", "/oauth/token")).status).toBe(405);
    await failed(
      send("POST", "/oauth/register", JSON.stringify({ redirect_uris: [redirect] }), FORM_TYPE),
      "invalid_request",
    );
    await failed(send("POST", "/oauth/token", "grant_type=authorization_code", JSON_TYPE), "invalid_request");
  });

  it("accepts client IDs and claim keys issued by earlier releases", async () => {
    const sign = (kind: string, value: string) =>
      createHmac("sha256", config.secret)
        .update(JSON.stringify(["draugh.oauth", config.resource, kind, value]))
        .digest("base64url");
    const payload = Buffer.from(JSON.stringify({ redirect_uris: [redirect] })).toString("base64url");
    const id = `${payload}.${sign("client", payload)}`;
    const reply = await authorize(query(id));
    expect(reply.status).toBe(302);
    const consent = new URL(reply.headers.get("location")!).searchParams.get("oauth")!;
    expect(await (await review({ action: "review", request: consent })).json()).toMatchObject({ name: "MCP client" });
    const code = "c".repeat(43);
    const key = `oauth:${sign("claim", JSON.stringify([code, id, redirect, challengeOf(verifier)]))}`;
    const host = {
      pollEnrollment: async (seen: string) =>
        seen === key
          ? ({ status: "approved", token: "tok", instance: iid("grok@bot"), scopes: ["read"] } as const)
          : ({ status: "expired" } as const),
    };
    const token = await send(
      "POST",
      "/oauth/token",
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: id,
        redirect_uri: redirect,
        code_verifier: verifier,
      }).toString(),
      FORM_TYPE,
      host,
    );
    expect(token.status).toBe(200);
  });

  it("registers bounded public clients", async () => {
    const reply = await register({ redirect_uris: [redirect] });
    expect(reply.status).toBe(201);
    expect(await reply.json()).toEqual({
      client_id: expect.any(String),
      client_name: "MCP client",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    });
    const named = { client_name: "n".repeat(100), redirect_uris: Array<string>(5).fill(redirect) };
    expect((await register(named)).status).toBe(201);
    await failed(register({ ...named, client_name: "n".repeat(101) }), "invalid_client_metadata");
    await failed(register({ ...named, token_endpoint_auth_method: "client_secret_basic" }), "invalid_client_metadata");
    await failed(register({ ...named, redirect_uris: Array(6).fill(redirect) }), "invalid_redirect_uri");
    await failed(register({ redirect_uris: [] }), "invalid_redirect_uri");
    await failed(register({ redirect_uris: [redirect, "http://client.test"] }), "invalid_redirect_uri");
    await failed(register({}), "invalid_client_metadata");
    await failed(send("POST", "/oauth/register", "{", JSON_TYPE), "invalid_client_metadata");
  });

  it.each([
    ["http://localhost:8787/callback", 201],
    ["http://127.0.0.1/cb", 201],
    ["http://[::1]:9/cb", 201],
    [`https://a.test/${"p".repeat(497)}`, 201],
    [`https://a.test/${"p".repeat(498)}`, 400],
    ["http://localhost.example.com:8787/callback", 400],
    ["http://127.0.0.2/cb", 400],
    ["https://user@a.test/cb", 400],
    ["https://:pass@a.test/cb", 400],
    ["ftp://localhost/cb", 400],
    ["myapp:https://a.test/cb", 400],
    ["https://localhost/cb", 201],
    [" https://a.test/cb", 400],
    ["https:a.test/cb", 400],
    ["https:https://a.test/cb", 400],
    ["https://a.test/c b", 400],
    ["https://a.test/é", 400],
    ["https://a.test\\cb", 400],
    ["https://a.test/cb#part", 400],
    ["https://a.test/cb?code=x", 400],
    ["https://a.test/cb?state=x", 400],
    ["https://a.test/cb?error=x", 400],
    ["https://a.test/cb?iss=x", 400],
    ["not a url", 400],
  ])("answers a registration for %s with %i", async (uri, status) => {
    expect((await register({ redirect_uris: [uri] })).status).toBe(status);
  });

  it.each([
    ["http://127.0.0.1:4100/cb", "http://127.0.0.1:5200/cb", 302],
    ["http://127.0.0.1:4100/cb", "http://127.0.0.1/cb", 302],
    ["http://[::1]:9/cb", "http://[::1]:10/cb", 302],
    ["https://127.0.0.1:4100/cb", "https://127.0.0.1:5200/cb", 400],
    ["http://127.0.0.1:4100/cb", "http://[::1]:4100/cb", 400],
    ["http://127.0.0.1:4100/cb", "http://127.0.0.1:4100/other", 400],
    ["http://127.0.0.1:4100/cb", "http://user@127.0.0.1:4100/cb", 400],
    ["http://127.0.0.1:4100/cb", " http://127.0.0.1:5200/cb", 400],
    ["http://127.0.0.1:4100/cb", "not a url", 400],
    ["http://localhost:8787/callback", "http://localhost:8787/callback", 302],
    ["http://localhost:8787/callback", "http://localhost:8788/callback", 400],
    ["https://a.test/cb", "https://a.test:444/cb", 400],
  ])("matches a client registered for %s asking for %s with %i", async (uri, redirect_uri, status) => {
    expect((await authorize(query(await clientId(uri), { redirect_uri }))).status).toBe(status);
  });

  it("checks every authorization parameter", async () => {
    const id = await clientId();
    const ask = (extra: Record<string, string>) => authorize(query(id, extra));
    expect((await ask({ resource: config.resource, state: "s".repeat(1024) })).status).toBe(302);
    for (const extra of [
      { resource: `${issuer}/other` },
      { response_type: "token" },
      { code_challenge_method: "plain" },
      { code_challenge: `!${challengeOf(verifier)}` },
      { code_challenge: `${challengeOf(verifier)}!` },
      { code_challenge: "" },
      { state: "s".repeat(1025) },
    ])
      await failed(ask(extra), "invalid_request");
    await failed(authorize(query(id), "&state=a&state=b"), "invalid_request");
    for (const scope of ["write", "read admin", "read read"]) await failed(ask({ scope }), "invalid_scope");
    const [payload, signature] = id.split(".");
    for (const client_id of [
      "",
      payload!,
      `${payload}.`,
      `.${signature}`,
      `${id}.extra`,
      `${id}x`,
      `${payload}.${"A".repeat(43)}`,
      `${payload}x.${signature}`,
      await consentFor(),
    ])
      await failed(ask({ client_id }), "invalid_client");
  });

  it("shows the owner what the client asked for", async () => {
    const show = async (extra: Record<string, string>, client = {}) =>
      (await review({ request: await consentFor(extra, client), action: "review" })).json();
    expect(await show({})).toEqual({ name: "MCP client", label: "", redirect, scopes: AGENT_SCOPES });
    expect(await show({ scope: " write  read ", name: "n", label: "l".repeat(33) }, { client_name: "Grok" })).toEqual({
      name: "Grok",
      label: "l".repeat(32),
      redirect,
      scopes: ["read", "write"],
    });
    expect(await show({ name: "bot" })).toMatchObject({ label: "bot" });
  });

  it("accepts only fresh consent, sealed for this server, from a human", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const request = await consentFor();
    const body = { request, action: "review" };
    const agent: Caller = { kind: "agent", instance: iid("codex@app"), scopes: new Set(["read"]) };
    await failed(review(body, { caller: agent }), "invalid_request");
    await failed(review({ ...body, action: "other" }), "invalid_request");
    await failed(review({ ...body, request: await clientId() }), "invalid_request");
    await failed(review(body, { settings: { ...config, secret: "t".repeat(32) } }), "invalid_request");
    await failed(review(body, { settings: { ...config, resource: "https://other.test/mcp" } }), "invalid_request");
    vi.setSystemTime(1_599_999);
    expect((await review(body)).status).toBe(200);
    vi.setSystemTime(1_600_000);
    await failed(review(body), "invalid_request");
  });

  it("returns a denial or one code to the client's own address", async () => {
    const { approved, host } = makeHost();
    const answer = async (extra: Record<string, string>, body: object) => {
      const reply = await review({ request: await consentFor(extra), ...body }, { host });
      return new URL((await reply.json()).redirect);
    };
    expect((await answer({}, { action: "deny" })).href).toBe(`${redirect}&error=access_denied`);
    expect((await answer({ state: "a&b" }, { action: "deny" })).href).toBe(
      `${redirect}&state=a%26b&error=access_denied`,
    );
    expect(approved).toEqual([]);
    const grant = { action: "approve", instance: "grok@bot", scopes: ["read"] };
    const back = await answer({}, grant);
    expect(back.href.replace(/[\w-]{43}$/, "CODE")).toBe(`${redirect}&code=CODE`);
    await answer({}, { ...grant, scopes: ["read", "write"], replace: "2026-01-01T00:00:00.000Z" });
    await answer({}, { ...grant, scopes: ["edit", "read"] });
    const key = expect.stringMatching(/^oauth:[\w-]{43}$/);
    const base = { instance: "grok@bot", remoteMcp: true };
    expect(approved).toStrictEqual([
      [key, { ...base, write: false, edit: false }, owner.instance],
      [key, { ...base, write: true, edit: false, replace: "2026-01-01T00:00:00.000Z" }, owner.instance],
      [key, { ...base, write: false, edit: true }, owner.instance],
    ]);
  });

  it("refuses identities and scopes the owner cannot give", async () => {
    const { approved, host } = makeHost();
    const request = await consentFor({ scope: "read write" });
    for (const body of [
      { instance: owner.instance, scopes: ["read"] },
      { instance: "public@web", scopes: ["read"] },
      { instance: "local@mcp", scopes: ["read"] },
      { instance: "local@cli", scopes: ["read"] },
      { instance: "local@loopback", scopes: ["read"] },
      { instance: "nobody", scopes: ["read"] },
      { scopes: ["read"] },
      { instance: "grok@bot" },
      { instance: "grok@bot", scopes: ["write"] },
      { instance: "grok@bot", scopes: ["read", "edit"] },
      { instance: "grok@bot", scopes: ["read", "read"] },
    ])
      await failed(review({ request, action: "approve", ...body }, { host }), "invalid_scope");
    expect(approved).toEqual([]);
  });

  it("exchanges a code only with its own client, address and verifier", async () => {
    const { host } = makeHost();
    const start = async (text: string) => {
      const client_id = await clientId();
      const reply = await authorize(query(client_id, { code_challenge: challengeOf(text) }));
      const request = new URL(reply.headers.get("location")!).searchParams.get("oauth");
      const answer = await review({ request, action: "approve", instance: "grok@bot", scopes: ["read"] }, { host });
      const code = new URL((await answer.json()).redirect).searchParams.get("code")!;
      return { grant_type: "authorization_code", client_id, redirect_uri: redirect, code, code_verifier: text };
    };
    const exchange = (params: Record<string, string>, extra = "") =>
      send("POST", "/oauth/token", new URLSearchParams(params) + extra, FORM_TYPE, host);
    for (const text of [verifier, "Az09._~-".repeat(16)]) {
      const reply = await exchange({ ...(await start(text)), resource: config.resource });
      expect(reply.status).toBe(200);
      expect(await reply.json()).toEqual({ access_token: "tok", token_type: "Bearer", scope: "read write" });
    }
    const good = await start(verifier);
    for (const extra of [{ grant_type: "refresh_token" }, { resource: issuer }])
      await failed(exchange({ ...good, ...extra }), "invalid_request");
    await failed(exchange(good, "&code=again"), "invalid_request");
    for (const extra of [
      { client_id: "other" },
      { redirect_uri: `${redirect}2` },
      { code: "c".repeat(43) },
      { code_verifier: "w".repeat(43) },
    ])
      await failed(exchange({ ...good, ...extra }), "invalid_grant");
    const polled: Array<string> = [];
    const pending: Pick<Host, "pollEnrollment"> = {
      pollEnrollment: async (id) => (polled.push(id), { status: "pending" }),
    };
    const poll = (params: Record<string, string>) =>
      send("POST", "/oauth/token", String(new URLSearchParams(params)), FORM_TYPE, pending);
    await failed(poll(good), "invalid_grant");
    expect(polled).toHaveLength(1);
    for (const extra of [
      { code_verifier: "v".repeat(42) },
      { code_verifier: "v".repeat(129) },
      { code_verifier: `!${verifier}` },
      { code_verifier: `${verifier}!` },
      { code: `!${good.code}` },
      { code: `${good.code}!` },
    ])
      await failed(poll({ ...good, ...extra }), "invalid_grant");
    expect(polled).toHaveLength(1);
  });
});
