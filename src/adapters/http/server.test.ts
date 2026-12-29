import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { Agent, createServer, IncomingMessage, request as httpRequest, type Server } from "node:http";
import { connect, Socket, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { duplexPair, PassThrough, type Duplex } from "node:stream";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentCaller,
  bid,
  iid,
  makeCard,
  makeEvent,
  makeFakeAssetStore,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeWorkspaceStore,
  runWorkspace,
  humanCaller,
  makeMark,
  cid,
} from "../../../test/fakes.ts";
import { SUPPORTED_ASSET_TYPES_MESSAGE } from "../../control/assets.ts";
import { API_ROUTES, openApiDocument } from "../../domain/api.ts";
import { makeAuthHandlers } from "../../control/handlers.ts";
import { AuthStoreLayer, type AuthStoreOptions } from "../auth/store.ts";
import { AssetStoreLayer } from "../fs/assets.ts";
import { kitSummaries } from "../card-render/kit-assets.ts";
import { TOOL_LIST } from "../mcp/server.ts";
import type { CardRecord, Scope } from "../../domain/board.ts";
import type { MarkRecord } from "../../domain/mark-record.ts";
import { MAX_BODY_BYTES, MAX_HOLD_CONNECTIONS, MAX_VIDEO_ASSET_BYTES } from "../../domain/limits.ts";
import { DEFAULT_PROJECT_ID } from "../../domain/workspace.ts";
import { instanceContent } from "../../domain/card-props.ts";
import { createRenderTokenCodec } from "./render-token.ts";
import { rejectCrossSite } from "./caller-auth.ts";
import { createAgentConnections, createHoldGate } from "./held-connections.ts";
import { formatSseFrame, formatWsFrame, pumpEvents } from "./live-events.ts";
import { jsonRecordOf, readBodyBytes } from "./request-body.ts";
import type { DeskHttpServerOptions } from "./request-context.ts";
import { createDeskHttpServer, type DeskHttpServer } from "./server.ts";

const SANDBOX_ORIGIN = "http://127.0.0.1:4243";
const LOOPBACK_HUMAN = new Map([["127.0.0.1", iid("tri@mac")]]);

interface HarnessOptions extends Partial<
  Pick<
    DeskHttpServerOptions,
    | "renderPdf"
    | "relayDir"
    | "webDistDir"
    | "tailnetOnly"
    | "publicRead"
    | "basePath"
    | "authenticate"
    | "trustProxy"
    | "exeDev"
    | "mcpUrl"
    | "oauth"
    | "proxyLogin"
    | "sandbox"
    | "allowedOrigins"
    | "signRenderToken"
    | "renderTokenTtlMs"
    | "now"
  >
> {
  readonly authOptions?: AuthStoreOptions;
  readonly assetsDir?: string;
  readonly assetBudgetBytes?: number;
  readonly cards?: ReadonlyArray<CardRecord>;
  readonly marks?: ReadonlyArray<MarkRecord>;
  readonly humans?: ReadonlyMap<string, ReturnType<typeof iid>>;
}

const listening: Array<Server> = [];

afterEach(async () => {
  await Promise.all(
    listening.splice(0).map(
      (server) =>
        new Promise((done) => {
          server.closeAllConnections();
          server.close(done);
        }),
    ),
  );
});

const harness = async ({
  cards = [],
  marks = [],
  humans = LOOPBACK_HUMAN,
  assetsDir,
  assetBudgetBytes,
  authOptions,
  ...serverOpts
}: HarnessOptions = {}) => {
  const bus = makeFakeEventBus();
  const workspaceStore = makeFakeWorkspaceStore();
  const capture = makeFakeCapture();
  const layer = Layer.mergeAll(
    makeFakeBoardStore({ cards, marks }).layer,
    capture.layer,
    bus.layer,
    authOptions ? AuthStoreLayer(authOptions) : makeFakeAuthStore(humans).layer,
    workspaceStore.layer,
  );
  const held = { count: () => 0 };
  const assetLayer = assetsDir === undefined ? makeFakeAssetStore().layer : AssetStoreLayer(assetsDir);
  const { workspace } = runWorkspace(layer, () => held.count(), {
    layer: assetLayer,
    ...(assetBudgetBytes === undefined ? {} : { budgetBytes: assetBudgetBytes }),
  });
  const auth = Effect.runSync(Effect.provide(makeAuthHandlers, layer));
  const desk: DeskHttpServer = createDeskHttpServer({
    workspace,
    auth,
    tailnetOnly: true,
    sandboxOrigin: SANDBOX_ORIGIN,
    heartbeatMs: 20,
    ...serverOpts,
  });
  held.count = desk.getHeldConnections;
  listening.push(desk.server);
  await new Promise<void>((done) => desk.server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(desk.server.address() as AddressInfo).port}`;
  return { base, desk, bus, capture, workspaceStore, workspace, auth };
};

interface CallInit extends RequestInit {
  readonly token?: string;
  readonly json?: unknown;
}

const call = (base: string, path: string, init: CallInit = {}): Promise<Response> => {
  const { token, json, headers, ...rest } = init;
  return fetch(`${base}${path}`, {
    ...rest,
    headers: {
      ...(json === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
};

const body = async (res: Response): Promise<unknown> => res.json();

const bodyAs = async <T>(res: Response): Promise<T> => (await res.json()) as T;

interface ErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly issues?: ReadonlyArray<unknown>;
    readonly currentBaseVersion?: string | null;
  };
}

interface Ticket {
  readonly enrollmentId: string;
  readonly userCode: string;
}

interface BoardBody {
  readonly cards: ReadonlyArray<unknown>;
  readonly marks: ReadonlyArray<unknown>;
  readonly openMarks: ReadonlyArray<unknown>;
}

interface RpcBody {
  readonly result: { readonly tools?: ReadonlyArray<unknown> };
  readonly error?: { readonly code: number; readonly message: string };
}

const enrollmentCall = (base: string, name: string, args: unknown, signal?: AbortSignal) =>
  call(base, "/mcp/enroll", {
    method: "POST",
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    signal: signal ?? null,
  });
const requestAccess = (base: string, args: unknown) => enrollmentCall(base, "request_access", args);
const claimAccess = (base: string, enrollmentId: string, waitSeconds = 0, signal?: AbortSignal) =>
  enrollmentCall(base, "claim_access", { enrollmentId, waitSeconds }, signal);
const enrollmentData = async <T>(res: Response): Promise<T> => {
  const { result } = await res.json();
  return { ...result.structuredContent, ...result._meta };
};
const enrollAgent = async (base: string, scopes: ReadonlyArray<Scope>, name = "codex"): Promise<string> => {
  const ticket = await enrollmentData<Ticket>(
    await requestAccess(base, { name, label: "vps-1", host: "vps", requestedScopes: scopes }),
  );
  const approved = await call(base, "/auth/approve", { method: "POST", json: { userCode: ticket.userCode, scopes } });
  expect(approved.status).toBe(200);
  const claimed = await enrollmentData<{ token: string }>(await claimAccess(base, ticket.enrollmentId, 5));
  expect(claimed).toMatchObject({ status: "approved", instance: `${name}@vps-1` });
  return claimed.token;
};

const serviceGrant = async (
  auth: Awaited<ReturnType<typeof harness>>["auth"],
  scopes: ReadonlyArray<Scope>,
  name = "codex",
) => {
  const ticket = await auth.enroll({ name, label: "vps-1", host: "vps", requestedScopes: scopes });
  await auth.approve({ userCode: ticket.userCode, scopes }, humanCaller);
  const claimed = await auth.pollEnrollment(ticket.enrollmentId);
  if (claimed.status !== "approved") throw new Error("missing test grant");
  return claimed.token;
};

const rawBytes = async (server: Server, remoteAddress: string | undefined, request: string): Promise<string> => {
  const [socket, client] = duplexPair();
  Object.defineProperty(socket, "remoteAddress", { value: remoteAddress });
  server.emit("connection", socket);
  client.setEncoding("utf8");
  client.write(request);
  let raw = "";
  for await (const chunk of client) raw += String(chunk);
  return raw;
};

const rawRequest = (
  server: Server,
  remoteAddress: string,
  method: string,
  path: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<string> => {
  const lines = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join("");
  return rawBytes(
    server,
    remoteAddress,
    `${method} ${path} HTTP/1.1\r\nHost: desk\r\n${lines}Content-Length: 0\r\nConnection: close\r\n\r\n`,
  );
};

const rawFrom = (server: Server, remoteAddress: string, path: string): Promise<string> =>
  rawBytes(server, remoteAddress, `GET ${path} HTTP/1.1\r\nHost: desk\r\nConnection: close\r\n\r\n`);

const rawGet = (server: Server, path: string, headers: ReadonlyArray<string>): Promise<string> =>
  rawBytes(server, "127.0.0.1", [`GET ${path} HTTP/1.0`, ...headers, "", ""].join("\r\n"));

const readUntil = async (res: Response, needle: string): Promise<string> => {
  const reader = res.body?.getReader();
  if (reader === undefined) throw new Error("no response body");
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes(needle)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
};

describe("adapters/http/server public routes", () => {
  it("keeps complete replies reusable and cuts off a partial reply on a route error", async () => {
    const { desk, base } = await harness({ mcpUrl: "https://m.test/mcp" });
    const remote = desk.remoteMcp!;
    listening.push(remote);
    await new Promise<void>((done) => remote.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`;
    for (const [server, url] of [
      [desk.server, base],
      [remote, origin],
    ] as const) {
      const next = once(server, "request");
      expect((await call(url, "/missing")).status).toBe(404);
      const [req] = await next;
      expect(req.socket.destroyed).toBe(false);

      server.prependOnceListener("request", (_req, res) => res.write("partial"));
      const interrupted = call(url, "/missing")
        .then((res) => res.text())
        .catch((err: unknown) => err);
      const [request] = await once(server, "request");
      await expect.poll(() => request.socket.destroyed).toBe(true);
      expect(await interrupted).toBeInstanceOf(TypeError);
    }
  });

  it("serves health with held connections, llms.txt, guide, and openapi", async () => {
    const { base } = await harness();
    expect(await body(await call(base, "/health"))).toMatchObject({ status: "ok", heldConnections: 0 });
    const llms = await call(base, "/llms.txt");
    expect(llms.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await llms.text()).toContain("Trust boundary");
    const guide = await call(base, "/guide/");
    expect(guide.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const open = await guide.text();
    expect(open).toContain("## Built-in kit");
    expect(open).toContain("`GET /guide` with your bearer token");
    expect(open).toContain("`GET /v1/cards/design-guide`");
    expect(await body(await call(base, "/v1/openapi.json"))).toMatchObject({ openapi: "3.1.0" });
    const kits = await call(base, "/v1/kits");
    expect(kits.headers.get("content-type")).toContain("application/json");
    expect(await body(kits)).toEqual(kitSummaries());
  });

  it("only a verified agent's guide read unlocks publishing for that agent", async () => {
    const content = "Keep http://127.0.0.1:4242 literal";
    const { base } = await harness({ cards: [makeCard("design-guide", { kind: "md", content })] });
    const token = await enrollAgent(base, ["read", "write"]);
    const put = () =>
      call(base, "/v1/cards/post", {
        method: "PUT",
        token,
        headers: { "if-none-match": "*", "idempotency-key": "post" },
        json: { kind: "md", content: "Hello" },
      });
    expect(await (await call(base, "/guide")).text()).not.toContain(content);
    expect((await call(base, "/guide", { token: "invalid" })).status).toBe(401);
    const blocked = await put();
    expect(blocked.status).toBe(403);
    expect((await bodyAs<ErrorBody>(blocked)).error.message).toContain("GET /guide");
    const guide = await call(base, "/guide", { token });
    expect(guide.headers.get("cache-control")).toBe("no-store");
    expect(await guide.text()).toContain(`> ${content}`);
    expect((await put()).status).toBe(200);
  });

  it("serves the agent setup snippet written against the request origin", async () => {
    const { base } = await harness();
    const setup = await call(base, "/setup");
    expect(setup.status).toBe(200);
    expect(setup.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const text = await setup.text();
    expect(text).toContain("## Visual review board (Draugh)");
    expect(text).toContain(`${base}/mcp/enroll`);
    expect(text).toContain("request_access");
    expect(text).toContain("claim_access");
    expect(text).toContain(`curl -s ${base}/guide -H "Authorization: Bearer $DRAUGH_TOKEN"`);
    expect(text).not.toMatch(/127\.0\.0\.1:4242\b/);
  });

  it("rewrites llms.txt and the guide onto the request origin", async () => {
    const { base } = await harness();
    const llms = await (await call(base, "/llms.txt")).text();
    expect(llms).toContain(`Paths below are relative to ${base}. MCP clients use Streamable HTTP at ${base}/mcp`);
    expect(llms).not.toMatch(/127\.0\.0\.1:4242\b/);
    const guide = await (await call(base, "/guide")).text();
    expect(guide).toContain(`relative to this Draugh's origin (\`${base}\``);
    expect(guide).not.toMatch(/127\.0\.0\.1:4242\b/);
  });

  it("derives the origin from validated Host, honors X-Forwarded-* only when trustProxy is enabled, and falls back to default", async () => {
    const untrusted = await harness();
    const untrustedMcpUrl = async (headers: ReadonlyArray<string>): Promise<string | undefined> =>
      /`(\S+)\/mcp\/enroll`/.exec(await rawGet(untrusted.desk.server, "/setup", headers))?.[1];
    expect(await untrustedMcpUrl(["Host: Desk.Tail-Net.ts.net", "X-Forwarded-Proto: HTTPS"])).toBe(
      "http://desk.tail-net.ts.net",
    );
    expect(
      await untrustedMcpUrl(["Host: 127.0.0.1:4242", "X-Forwarded-Host: evil.example", "X-Forwarded-Proto: https"]),
    ).toBe("http://127.0.0.1:4242");

    const { desk } = await harness({ trustProxy: true });
    const mcpUrl = async (headers: ReadonlyArray<string>): Promise<string | undefined> =>
      /`(\S+)\/mcp\/enroll`/.exec(await rawGet(desk.server, "/setup", headers))?.[1];

    expect(await mcpUrl([])).toBe("http://127.0.0.1:4242");
    expect(await mcpUrl(["Host: Desk.Tail-Net.ts.net", "X-Forwarded-Proto: HTTPS"])).toBe(
      "https://desk.tail-net.ts.net",
    );
    expect(await mcpUrl(["Host: inner:4242", "X-Forwarded-Host: proxy.ts.net", "X-Forwarded-Proto: https"])).toBe(
      "https://proxy.ts.net",
    );
    expect(await mcpUrl(["Host: [::1]:9000"])).toBe("http://[::1]:9000");
    expect(await mcpUrl(["Host: desk.ts.net:8443", "X-Forwarded-Proto: ftp"])).toBe("http://desk.ts.net:8443");
    expect(await mcpUrl(["Host: evil.example/path"])).toBe("http://127.0.0.1:4242");
    expect(await mcpUrl(["Host: user@evil.example"])).toBe("http://127.0.0.1:4242");
    expect(await mcpUrl(["Host: evil.example?<script>"])).toBe("http://127.0.0.1:4242");
    expect(await mcpUrl(["Host: bad host"])).toBe("http://127.0.0.1:4242");
  });

  it("returns a not_found envelope for unknown routes", async () => {
    const { base } = await harness();
    const res = await call(base, "/v2/nope");
    expect(res.status).toBe(404);
    expect(await body(res)).toEqual({ error: { code: "not_found", message: "route not found: GET /v2/nope" } });
  });

  it("answers 404 for a method that has no routes", async () => {
    const { base } = await harness();
    const res = await call(base, "/v1/board", { method: "OPTIONS" });
    expect(res.status).toBe(404);
    expect(await body(res)).toMatchObject({ error: { message: "route not found: OPTIONS /v1/board" } });
  });

  it.each([
    ["http://desk/v1/cards?ids=hero", 200],
    ["http://desk/v1/cards", 400],
    ["http://desk/health///", 200],
    ["http://[bad/health", 404],
  ])("routes the absolute-form target %s with its query", async (target, status) => {
    const { desk } = await harness({ cards: [makeCard("hero")] });
    expect(await rawGet(desk.server, target, ["Host: desk"])).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
  });

  it("serves the OpenAPI contract derived from API_ROUTES and routes every entry in it", async () => {
    const { base } = await harness();
    expect(await body(await call(base, "/v1/openapi.json"))).toEqual(openApiDocument());
    const routed = async (res: Response, key: string): Promise<boolean> => {
      if (key !== "GET /v1/stream") return !(await res.text()).includes("route not found");
      await res.body?.cancel();
      return res.status === 200;
    };
    const unrouted: Array<string> = [];
    for (const route of API_ROUTES) {
      const res = await call(base, route.template.replaceAll(/:\w+/g, "x"), { method: route.method });
      if (!(await routed(res, route.key))) unrouted.push(route.key);
    }
    expect(unrouted).toEqual([]);
  });
});

describe("adapters/http/server tailnet gate", () => {
  it("rejects non-tailnet source IPs and admits tailnet ones", async () => {
    const { desk } = await harness();
    const outside = await rawFrom(desk.server, "203.0.113.9", "/health");
    expect(outside).toMatch(/^HTTP\/1\.1 401 /);
    expect(outside).toContain('"code":"unauthorized"');
    expect(outside).toContain("Draugh accepts only tailnet and loopback clients");
    expect(await rawFrom(desk.server, "100.101.102.103", "/health")).toMatch(/^HTTP\/1\.1 200 /);
    expect(await rawFrom(desk.server, "::ffff:100.64.0.7", "/health")).toMatch(/^HTTP\/1\.1 200 /);
  });

  it("admits any source IP when tailnetOnly is off", async () => {
    const { desk } = await harness({ tailnetOnly: false });
    expect(await rawFrom(desk.server, "203.0.113.9", "/health")).toMatch(/^HTTP\/1\.1 200 /);
  });
});

describe("adapters/http/server auth", () => {
  it("never infers a local human when the socket has no peer address", async () => {
    const { desk, auth } = await harness({ tailnetOnly: false, authOptions: {} });
    const lookup = vi.spyOn(auth, "whois");
    const result = await rawBytes(desk.server, undefined, "GET /v1/board HTTP/1.0\r\nHost: desk\r\n\r\n");
    expect(result).toMatch(/^HTTP\/1\.1 401 /);
    expect(lookup).toHaveBeenCalledWith("", undefined, false);
  });

  it("checks WhoIs before direct tailnet reads, writes and enrollment approval", async () => {
    const owner = "100.64.0.1";
    const other = "100.64.0.2";
    const tagged = "100.64.0.3";
    const { desk, base } = await harness({
      authOptions: {
        tailscaleLogins: new Set(["owner@example.org"]),
        runCommand: async (_, args) => {
          const ip = args.at(-1);
          return JSON.stringify({
            UserProfile: { LoginName: ip === other ? "owner@other.org" : "Owner@example.org" },
            Node: { Tags: ip === tagged ? ["tag:server"] : [] },
          });
        },
      },
    });
    const ticket = await enrollmentData<Ticket>(
      await requestAccess(base, { name: "reviewer", host: "test", label: "test", requestedScopes: ["read"] }),
    );
    const postFrom = (ip: string, path: string, value: unknown) => {
      const body = JSON.stringify(value);
      return rawBytes(
        desk.server,
        ip,
        `POST ${path} HTTP/1.1\r\nHost: desk\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
    };
    for (const ip of [other, tagged, owner]) {
      const status = ip === owner ? /^HTTP\/1.1 2\d\d/ : /^HTTP\/1.1 401/;
      expect(await rawFrom(desk.server, ip, "/v1/board")).toMatch(status);
      expect(await postFrom(ip, "/v1/boards", { projectId: "default", name: "Example" })).toMatch(status);
      expect(await postFrom(ip, "/auth/approve", { userCode: ticket.userCode, scopes: ["read"] })).toMatch(status);
    }
  });

  it("requires an approved Serve login for human operations and preserves bearer scopes", async () => {
    const owner = { "tailscale-user-login": "owner@example.org" };
    const { base } = await harness({
      authOptions: { tailscaleLogins: new Set(["owner@example.org"]), tailscaleServe: true },
    });
    const ticket = await enrollmentData<Ticket>(
      await requestAccess(base, { name: "reviewer", host: "test", label: "test", requestedScopes: ["read"] }),
    );
    const approve = { method: "POST", json: { userCode: ticket.userCode, scopes: ["read"] } };
    const create = { method: "POST", json: { projectId: "default", name: "Example" } };
    for (const headers of [{}, { "x-forwarded-for": "100.64.0.1" }, { "tailscale-user-login": "owner@other.org" }]) {
      expect((await call(base, "/v1/board", { headers })).status).toBe(401);
      expect((await call(base, "/v1/boards", { ...create, headers })).status).toBe(401);
      expect((await call(base, "/auth/approve", { ...approve, headers })).status).toBe(401);
    }
    expect((await call(base, "/v1/board", { headers: owner })).status).toBe(200);
    expect((await call(base, "/v1/boards", { ...create, headers: owner })).ok).toBe(true);
    expect((await call(base, "/auth/approve", { ...approve, headers: owner })).ok).toBe(true);
    const { token } = await enrollmentData<{ token: string }>(await claimAccess(base, ticket.enrollmentId));
    expect((await call(base, "/v1/board", { token })).status).toBe(200);
    expect((await call(base, "/v1/boards", { ...create, token })).status).toBe(403);
    expect((await call(base, "/auth/approve", { ...approve, token })).status).toBe(403);
  });
  it("logs a browser report for a human, with the browser it came from, and refuses agents", async () => {
    const logged = vi.spyOn(console, "error");
    const { base } = await harness({ authOptions: {} });
    const page = { doing: "touch from 200,142", cards: 5, livePages: 1, zoom: 0.12, build: "index-a.js" };
    const entry = {
      event: "error",
      message: "boom",
      board: "main",
      screen: "402x714@3",
      page: { ...page, doing: "idle" },
      previousPage: { ...page, secondsAgo: 1, killedByBrowser: true },
    };
    const report = { method: "POST", json: entry, headers: { "user-agent": "iPhone Safari" } };
    const accepted = await call(base, "/v1/browser-log", report);
    expect([accepted.status, await body(accepted)]).toEqual([202, { logged: true }]);
    const line = String(logged.mock.calls[0]?.[0]);
    expect(JSON.parse(line.replace("browser ", ""))).toMatchObject({ ...entry, userAgent: "iPhone Safari" });
    const stale = { ...report, json: { ...entry, event: "stale-build" } };
    expect((await call(base, "/v1/browser-log", stale)).status).toBe(202);
    const grant = { method: "POST", json: { instance: "codex@vm", scopes: ["read"] } };
    const { token } = await (await call(base, "/auth/grants", grant)).json();
    expect((await call(base, "/v1/browser-log", { ...report, token })).status).toBe(403);
    const tooLong = { ...entry, message: "x".repeat(2_001) };
    expect((await call(base, "/v1/browser-log", { ...report, json: tooLong })).status).toBe(400);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
  it("logs an unexpected failure without its query, and stays quiet about expected ones", async () => {
    const logged = vi.spyOn(console, "error");
    const outage = new Error("database is down");
    const { base } = await harness({ authenticate: () => Promise.reject(outage) });
    expect((await call(base, "/v1/board?secret=private")).status).toBe(500);
    expect(logged.mock.calls).toEqual([["request failed: GET /v1/board", outage]]);
    const healthy = await harness();
    expect((await call(healthy.base, "/v1/cards/missing")).status).toBe(404);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
  it("reads only the configured proxy's identity header", async () => {
    const emails = new Set(["owner@example.org"]);
    const exe = { "x-exedev-email": "owner@example.org", "x-forwarded-for": "203.0.113.9" };
    const tailscale = { "tailscale-user-login": "owner@example.org" };
    const status = async (base: string, headers: Record<string, string>) =>
      (await call(base, "/v1/board", { headers })).status;
    const onExe = await harness({ exeDev: true, authOptions: { exeDevEmails: emails } });
    expect(await status(onExe.base, exe)).toBe(200);
    expect(await status(onExe.base, tailscale)).toBe(401);
    expect(await status(onExe.base, { ...exe, "x-exedev-email": "other@example.org" })).toBe(401);
    const onTailscale = await harness({ authOptions: { tailscaleLogins: emails, tailscaleServe: true } });
    expect(await status(onTailscale.base, exe)).toBe(401);
    expect(await status(onTailscale.base, tailscale)).toBe(200);
  });
  it("refuses an exe.dev sign-in at /mcp but accepts a Draugh token beside it", async () => {
    const { base } = await harness({
      exeDev: true,
      authOptions: { exeDevEmails: new Set(["owner@example.org"]) },
    });
    const headers = { "x-exedev-email": "owner@example.org" };
    const ping = { method: "POST", json: { jsonrpc: "2.0", id: 1, method: "ping" }, headers };
    const refused = await call(base, "/mcp", ping);
    expect(refused.status).toBe(403);
    expect((await bodyAs<ErrorBody>(refused)).error.message).toContain("Connect agents with a Draugh token");
    const grant = { method: "POST", json: { instance: "codex@vm", scopes: ["read"] }, headers };
    const { token } = await (await call(base, "/auth/grants", grant)).json();
    expect((await call(base, "/mcp", { ...ping, token })).status).toBe(200);
    const apiGrant = { method: "POST", json: { instance: "api@vm", apiOnly: true }, headers };
    const { token: apiToken } = await (await call(base, "/auth/grants", apiGrant)).json();
    const apiOnly = await call(base, "/mcp", { ...ping, token: apiToken });
    expect(apiOnly.status).toBe(403);
    expect((await bodyAs<ErrorBody>(apiOnly)).error.message).toBe("This token is for the HTTP API only");
  });
  it("names the sign-in provider and offers OAuth only to a human", async () => {
    const emails = new Set(["owner@example.org"]);
    const oauth = { resource: "https://m.test/mcp", approvalBase: "https://app.test", secret: "s".repeat(32) };
    const me = async (options: HarnessOptions, headers = {}) => {
      const { base } = await harness({ authOptions: {}, ...options });
      const issue = { method: "POST", json: { instance: "codex@vm" }, headers };
      const { token } = await (await call(base, "/auth/grants", issue)).json();
      const agent = await (await call(base, "/auth/me", { token })).json();
      expect(agent).toEqual({ instance: "codex@vm", kind: "agent", scopes: ["read"], provider: "token" });
      const human = await (await call(base, "/auth/me", { headers })).json();
      expect(human.kind).toBe("human");
      return [human.provider, human.oauth, human.mcpUrl];
    };
    expect(await me({})).toEqual(["local", undefined, undefined]);
    expect(await me({ oauth, mcpUrl: oauth.resource })).toEqual(["local", true, oauth.resource]);
    expect(
      await me(
        { authOptions: { tailscaleLogins: emails, tailscaleServe: true } },
        { "tailscale-user-login": "owner@example.org" },
      ),
    ).toEqual(["tailscale", undefined, undefined]);
    expect(
      await me({ exeDev: true, authOptions: { exeDevEmails: emails } }, { "x-exedev-email": "owner@example.org" }),
    ).toEqual(["exe.dev", undefined, undefined]);
  });

  it("explains why OAuth review and remote tokens are refused", async () => {
    const oauth = { resource: "https://m.test/mcp", approvalBase: "https://app.test", secret: "s".repeat(32) };
    const off = await harness({ authOptions: {} });
    const on = await harness({ authOptions: {}, oauth, mcpUrl: oauth.resource });
    const refusal = async (base: string, path: string, init: CallInit) => {
      const res = await call(base, path, { method: "POST", ...init });
      return [res.status, (await bodyAs<ErrorBody>(res)).error?.message];
    };
    expect(await refusal(off.base, "/auth/oauth", { json: {} })).toEqual([404, "OAuth disabled"]);
    for (const body of ["{}", new TextEncoder().encode("{}")])
      expect(await refusal(on.base, "/auth/oauth", { body })).toEqual([403, "Expected JSON"]);
    expect((await call(on.base, "/auth/oauth", { method: "POST", json: {} })).status).toBe(400);
    const remote = { instance: "pi@vm", remoteMcp: true };
    expect(await refusal(off.base, "/auth/grants", { json: remote })).toEqual([403, "Remote MCP is disabled"]);
    expect((await call(on.base, "/auth/grants", { method: "POST", json: remote })).status).toBe(201);
    expect(off.desk.remoteMcp).toBeUndefined();
  });

  it("serves scoped agent routes on the remote listener and explains refusals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-remote-"));
    const persistPath = join(dir, "auth.json");
    const grant = (token: string, scopes: ReadonlyArray<string>, extra = {}) => ({
      instance: `${token}@vm`,
      scopes,
      approvedBy: "tri@mac",
      approvedAt: "2026-01-01T00:00:00.000Z",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      ...extra,
    });
    const grants = [
      grant("good", ["read", "write"], { remoteMcp: true }),
      grant("ro", ["read"], { remoteMcp: true }),
      grant("wide", ["read", "webhooks"], { remoteMcp: true }),
      grant("local", ["read"]),
    ];
    writeFileSync(persistPath, JSON.stringify({ enrollments: [], grants }));
    const oauth = { resource: "https://m.test/mcp", approvalBase: "https://app.test", secret: "s".repeat(32) };
    const { base: app, desk } = await harness({
      authOptions: { persistPath },
      oauth,
      mcpUrl: oauth.resource,
      cards: [makeCard("hero")],
      marks: [makeMark("m1")],
    });
    const listener = desk.remoteMcp!;
    listening.push(listener);
    await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
    const port = (listener.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    for (const path of ["/auth/me", "/v1/workspace", "/v1/marks", "/v1/cards/hero"])
      expect((await call(base, `/agent${path}`, { token: "good" })).status, path).toBe(200);
    const boardRes = await call(base, "/agent/v1/board", { token: "good" });
    expect(boardRes.status).toBe(200);
    expect(boardRes.headers.get("cache-control")).toBe("no-store");
    expect(await boardRes.json()).not.toHaveProperty("sandboxOrigin");
    const putCard = { kind: "md", title: "Draft", content: "# draft", baseVersion: null, idempotencyKey: "k1" };
    const roPutBad = await call(base, "/agent/v1/cards/draft", { method: "PUT", json: {}, token: "ro" });
    expect(roPutBad.status).toBe(403);
    expect((await bodyAs<ErrorBody>(roPutBad)).error.message).toContain("write-or-edit");
    expect((await call(base, "/agent/v1/cards/draft", { method: "PUT", json: putCard, token: "ro" })).status).toBe(403);
    expect((await call(base, "/agent/v1/cards/draft", { method: "PUT", json: putCard, token: "good" })).status).toBe(
      200,
    );
    const roReply = await call(base, "/agent/v1/marks/m1/reply", {
      method: "POST",
      json: { status: "working", reply: "nope" },
      token: "ro",
    });
    expect(roReply.status).toBe(403);
    expect((await bodyAs<ErrorBody>(roReply)).error.message).toContain("lacks the 'write' scope");
    const marksBeforeReply = await (await call(base, "/agent/v1/marks", { token: "ro" })).json();
    expect(marksBeforeReply.items.find((m: { id: string }) => m.id === "m1")?.replyCount ?? 0).toBe(0);
    const reply = { method: "POST", json: { status: "working" }, token: "good" };
    expect((await call(base, "/agent/v1/marks/m1/reply", reply)).status).toBe(200);

    const refusal = async (path: string, init: CallInit) => {
      const res = await call(base, path, init);
      expect(res.headers.get("cache-control")).toContain("no-store");
      return [res.status, (await bodyAs<ErrorBody>(res)).error.message, res.headers.get("www-authenticate")];
    };
    const ping = { method: "POST", json: { jsonrpc: "2.0", id: 1, method: "ping" } };
    const mcpOk = await call(base, "/mcp", { ...ping, token: "good" });
    expect(mcpOk.status).toBe(200);
    expect(mcpOk.headers.get("cache-control")).toBe("no-store");
    for (const [path, init] of [
      ["/agent/v1/boards", {}],
      ["/agent/v1/board?key=good", {}],
      ["/agent/v1/cards/hero?png=1", {}],
      ["/other", {}],
    ] as const)
      expect(await refusal(path, { token: "good", ...init })).toEqual([404, "route not found", null]);
    expect(await refusal("/mcp", { ...ping, token: "local" })).toEqual([
      403,
      "This grant does not allow remote access",
      null,
    ]);
    expect(await refusal("/mcp", { ...ping, token: "wide" })).toEqual([
      403,
      "Only read, write and edit scopes are accepted here",
      null,
    ]);
    expect(await refusal("/mcp", { ...ping, token: "good", headers: { origin: "https://other.test" } })).toEqual([
      403,
      "Unexpected agent origin",
      null,
    ]);
    const challenge = 'Bearer resource_metadata="https://m.test/.well-known/oauth-protected-resource/mcp"';
    expect((await refusal("/mcp", ping))[2]).toBe(challenge);
    expect((await refusal("/agent/v1/board", {}))[2]).not.toBe(challenge);
    expect((await call(base, "/.well-known/oauth-protected-resource")).status).toBe(200);
    const discovery = await call(base, "/.well-known/oauth-authorization-server");
    expect(discovery.headers.get("referrer-policy")).toBe("no-referrer");
    const getWithOversizedBody = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port,
          method: "GET",
          path: "/.well-known/oauth-authorization-server",
          headers: { "content-length": "16385" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end("x".repeat(16385));
    });
    expect(getWithOversizedBody).toBe(200);
    const foreignOrigin = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { hostname: "127.0.0.1", port, path: "//evil.test/.well-known/oauth-authorization-server" },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(foreignOrigin).toBe(404);
    const keepAlive = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const ask = () =>
        new Promise<{ status: number; reused: boolean }>((resolve, reject) => {
          const req = httpRequest(
            { hostname: "127.0.0.1", port, path: "/.well-known/oauth-authorization-server", agent: keepAlive },
            (res) => {
              res.resume();
              res.on("end", () => resolve({ status: res.statusCode ?? 0, reused: req.reusedSocket }));
            },
          );
          req.on("error", reject);
          req.end();
        });
      expect(await ask()).toEqual({ status: 200, reused: false });
      expect(await ask()).toEqual({ status: 200, reused: true });
    } finally {
      keepAlive.destroy();
    }

    expect((await call(base, "/agent/v1/marks?wait=1", { token: "ro" })).status).toBe(200);
    const heldApi = call(base, "/agent/v1/marks?wait=30", { token: "ro" });
    const cutApi = heldApi.catch((err: unknown) => err);
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    await call(app, "/auth/revoke", { method: "POST", json: { instance: "ro@vm" } });
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
    expect(await cutApi).toBeInstanceOf(TypeError);

    const args = { name: "wait_for_feedback", arguments: { timeoutSec: 30 } };
    const held = call(base, "/mcp", {
      ...ping,
      json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: args },
      token: "good",
    });
    const cut = held.catch((err: unknown) => err);
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    await call(app, "/auth/revoke", { method: "POST", json: { instance: "good@vm" } });
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
    expect(await cut).toBeInstanceOf(TypeError);

    const layer = Layer.mergeAll(
      makeFakeBoardStore().layer,
      makeFakeCapture("ready").layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      makeFakeWorkspaceStore().layer,
    );
    const { workspace } = runWorkspace(layer);
    const fakeAuth = await Effect.runPromise(makeAuthHandlers.pipe(Effect.provide(AuthStoreLayer({}))));
    const customDesk = createDeskHttpServer({
      workspace,
      tailnetOnly: false,
      sandboxOrigin: SANDBOX_ORIGIN,
      mcpUrl: oauth.resource,
      auth: {
        ...fakeAuth,
        verifyBearer: async (token) => {
          if (token === "human-remote")
            return { kind: "human", instance: iid("h@vm"), scopes: new Set(["read"]), remoteMcp: true };
          if (token === "no-read")
            return { kind: "agent", instance: iid("empty@vm"), scopes: new Set(), remoteMcp: true };
          return null;
        },
      },
    });
    const customListener = customDesk.remoteMcp!;
    listening.push(customListener);
    await new Promise<void>((done) => customListener.listen(0, "127.0.0.1", done));
    const customBase = `http://127.0.0.1:${(customListener.address() as AddressInfo).port}`;
    expect((await call(customBase, "/mcp", { ...ping, token: "human-remote" })).status).toBe(403);
    expect((await call(customBase, "/mcp", { ...ping, token: "no-read" })).status).toBe(403);
  });

  it("ends an identity's open connections when a new token replaces its old one", async () => {
    const { base, desk } = await harness({ authOptions: {} });
    const access = { name: "codex", label: "vm", host: "vm" };
    const collect = async () => {
      const ticket = await enrollmentData<Ticket>(await requestAccess(base, access));
      const json = { userCode: ticket.userCode, scopes: ["read"] };
      expect((await call(base, "/auth/approve", { method: "POST", json })).status).toBe(200);
      return (await enrollmentData<{ token: string }>(await claimAccess(base, ticket.enrollmentId))).token;
    };
    const stream = async (token: string) => (await call(base, "/v1/stream", { token })).text();
    const first = stream(await collect()).catch((err: unknown) => err);
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    const second = await collect();
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
    expect(await first).toBeInstanceOf(TypeError);
    const replaced = stream(second).catch((err: unknown) => err);
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    const { grants } = await (await call(base, "/auth/grants")).json();
    const json = { instance: "codex@vm", replace: grants[0].approvedAt };
    expect((await call(base, "/auth/grants", { method: "POST", json })).status).toBe(201);
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
    expect(await replaced).toBeInstanceOf(TypeError);
  });

  it("serves the app at its sign-in paths and marks pages that need a login", async () => {
    const webDistDir = mkdtempSync(join(tmpdir(), "desk-login-"));
    writeFileSync(join(webDistDir, "index.html"), "<head></head>");
    const page = async (proxyLogin: boolean) => {
      const { base } = await harness({ webDistDir, proxyLogin });
      for (const path of ["/x/login", "/login/x"]) expect((await call(base, path)).status).toBe(404);
      const pages = await Promise.all(
        ["/", "/login", "/approve/"].map(async (path) => (await call(base, path)).text()),
      );
      expect(new Set(pages).size).toBe(1);
      return pages[0];
    };
    expect(await page(false)).toBe("<head></head>");
    expect(await page(true)).toBe('<head><meta name="draugh-login" content="required"></head>');
  });

  it("serves cards on the Board's own origin when the sandbox is mounted there", async () => {
    const webDistDir = mkdtempSync(join(tmpdir(), "desk-shared-"));
    writeFileSync(join(webDistDir, "index.html"), "<head></head>");
    const sandbox = createServer((req, res) => res.end(`card ${req.url}`));
    const cards = [makeCard("hero")];
    const shared = await harness({ webDistDir, sandbox, cards, trustProxy: true });
    const split = await harness({ webDistDir, cards });
    const get = async (base: string, path: string) => (await call(base, path)).text();
    expect(await get(shared.base, "/s/hero?rt=token")).toBe("card /s/hero?rt=token");
    expect((await call(split.base, "/s/hero")).status).toBe(404);

    const script = "<script>window.__DRAUGH_SANDBOX_ORIGIN__=location.origin;</script>";
    expect(await get(shared.base, "/")).toBe(`<head>${script}</head>`);
    expect(await get(split.base, "/")).toBe("<head></head>");
    const etag = async (base: string) => (await call(base, "/")).headers.get("etag");
    expect(await etag(shared.base)).not.toBe(await etag(split.base));

    const headers = { "x-forwarded-host": "board.example", "x-forwarded-proto": "https" };
    const page = await call(shared.base, "/p/hero", { headers });
    expect(page.headers.get("content-security-policy")).toContain("frame-src https://board.example;");
    expect(await page.text()).toContain('<iframe src="https://board.example/s/hero');
    expect(await get(split.base, "/p/hero")).toContain(`<iframe src="${SANDBOX_ORIGIN}/s/hero`);
  });
  it("distinguishes local-only calls from forwarded requests without an identity", async () => {
    const { base } = await harness({ authOptions: {} });
    expect((await call(base, "/v1/board")).ok).toBe(true);
    for (const headers of [
      { "x-forwarded-for": "100.64.0.1" },
      { forwarded: "for=peer" },
      { "tailscale-user-name": "Other" },
    ])
      expect((await call(base, "/v1/board", { headers })).status).toBe(401);
  });

  it("requires a bearer token or a WhoIs human", async () => {
    const { base } = await harness({ humans: new Map() });
    const anonymous = await call(base, "/v1/board");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toBe("Bearer");
    expect((await call(base, "/v1/board", { token: "forged" })).status).toBe(401);
  });

  it("enrolls an agent, scopes its token, keeps human-only routes human, and revokes", async () => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read", "write"]);
    expect((await call(base, "/v1/board", { token })).status).toBe(200);
    const webhook = await call(base, "/v1/webhooks", { method: "POST", token, json: {} });
    expect(webhook.status).toBe(403);
    expect((await bodyAs<ErrorBody>(webhook)).error.message).toContain("'webhooks'");
    const approve = await call(base, "/auth/approve", { method: "POST", token, json: { userCode: "x", scopes: [] } });
    expect(approve.status).toBe(403);
    expect((await bodyAs<ErrorBody>(approve)).error.message).toBe("human-only action; agent tokens cannot do this");
    expect((await call(base, "/v1/palette", { method: "PUT", token, json: { palette: "night" } })).status).toBe(403);
    expect(await body(await call(base, "/auth/grants"))).toMatchObject({ grants: [{ instance: "codex@vps-1" }] });
    const revoked = await call(base, "/auth/revoke", { method: "POST", json: { instance: "codex@vps-1" } });
    expect(await body(revoked)).toEqual({ revoked: true });
    expect((await call(base, "/v1/board", { token })).status).toBe(401);
  });

  it.each([
    ["Bearer TOKEN", "agent"],
    ["bearer TOKEN", "agent"],
    ["Bearer    TOKEN", "agent"],
    ["NotBearer TOKEN", "human"],
    ["Bearer TOKEN extra", "human"],
    ["Bearer", "human"],
  ])("reads 'Authorization: %s' as a request from the %s", async (authorization, kind) => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read"]);
    const me = await call(base, "/auth/me", { headers: { authorization: authorization.replace("TOKEN", token) } });
    expect(await body(me)).toMatchObject({ kind });
  });

  it("frees a held slot once however often it is released", () => {
    const gate = createHoldGate(2);
    const release = gate.acquire();
    gate.acquire();
    release();
    release();
    expect(gate.count()).toBe(1);
  });

  it("keeps a human's connections open when their instance is revoked", async () => {
    const { base, bus } = await harness();
    const { ws, waitFor, closed } = await openWs(`${base.replace("http", "ws")}/v1/ws?since=0`);
    const revoke = await call(base, "/auth/revoke", { method: "POST", json: { instance: "tri@mac" } });
    expect(await body(revoke)).toEqual({ revoked: false });
    Effect.runSync(bus.shape.publish(makeEvent(3)));
    expect(await waitFor(1)).toEqual([makeEvent(3)]);
    ws.close();
    await closed;
  });

  it("forgets an agent's connection once it closes", async () => {
    const agents = createAgentConnections();
    const connection = new PassThrough();
    const destroy = vi.spyOn(connection, "destroy");
    agents.add(agentCaller.instance, connection);
    connection.destroy();
    await once(connection, "close");
    agents.close(agentCaller.instance);
    agents.add(agentCaller.instance, connection);
    agents.close(agentCaller.instance);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it.each(["works", "can't be saved"])("cuts off a revoked agent, and only it, when the revoke %s", async (outcome) => {
    const { base, desk, workspace, auth } = await harness();
    if (outcome !== "works") Object.assign(auth, { revoke: () => Promise.reject(new Error("disk full")) });
    await call(base, "/v1/boards", { method: "POST", json: { projectId: "default", name: "Side", id: "side" } });
    const connect = async (name: string) => {
      const token = await serviceGrant(auth, ["read", "webhooks"], name);
      const stream = await call(base, "/v1/stream?board=side", { token });
      const socket = await new Promise<Duplex>((done) => {
        const upgrade = httpRequest(`${base}/v1/ws`, { headers: { ...WS_HEADERS, authorization: `Bearer ${token}` } });
        upgrade.on("upgrade", (_res, opened) => done(opened.resume())).end();
      });
      const hook = await bodyAs<{ readonly id: string }>(
        await call(base, "/v1/webhooks?board=side", {
          method: "POST",
          token,
          json: { url: "http://100.101.1.2/hook", events: ["review.submitted"] },
        }),
      );
      return { stream, socket, caller: { ...agentCaller, instance: iid(`${name}@vps-1`) }, hookId: hook.id };
    };
    const revoked = await connect("codex");
    const kept = await connect("pi");
    expect(desk.getHeldConnections()).toBe(4);
    const closed = once(revoked.socket, "close");
    await call(base, "/auth/revoke", { method: "POST", json: { instance: "codex@vps-1" } });
    await closed;
    await expect(revoked.stream.text()).rejects.toThrow();
    await vi.waitFor(() => expect(desk.getHeldConnections()).toBe(2));
    expect(kept.socket.destroyed).toBe(false);
    const side = await workspace.board(bid("side"));
    const deleteHook = async ({ hookId, caller }: typeof kept) =>
      side.deleteWebhook(hookId, { ...caller, scopes: new Set(["webhooks"]) });
    expect(await deleteHook(revoked)).toEqual({ deleted: false });
    expect(await deleteHook(kept)).toEqual({ deleted: true });
    kept.socket.destroy();
  });

  it("discovers only enrollment tools, ignores notifications and rejects cross-origin requests", async () => {
    const { base } = await harness();
    const send = (method: string, id?: number, headers?: Record<string, string>) =>
      call(base, "/mcp/enroll", { method: "POST", headers: headers ?? {}, json: { jsonrpc: "2.0", id, method } });
    expect(await body(await send("initialize", 1))).toMatchObject({ id: 1, result: { capabilities: { tools: {} } } });
    expect((await send("notifications/initialized")).status).toBe(202);
    const { result } = await (await send("tools/list", 2)).json();
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual(["request_access", "claim_access"]);
    expect(await body(await send("events/poll", 3))).toMatchObject({ error: { code: -32601 } });
    expect((await send("initialize", 4, { origin: "https://other.example" })).status).toBe(403);
  });

  it("reports a pending enrollment immediately when wait is 0", async () => {
    const { base } = await harness();
    const ticket = await enrollmentData<Ticket>(
      await requestAccess(base, { name: "pi", label: "mac", host: "mac", requestedScopes: ["read"] }),
    );
    expect(ticket).toMatchObject({ userCode: expect.stringMatching(/^DESK-/) });
    expect(await enrollmentData(await claimAccess(base, ticket.enrollmentId))).toEqual({ status: "pending" });
    expect((await claimAccess(base, "enr-404")).status).toBe(404);
    for (const requestedScopes of [["read", "webhooks"], ["admin"], ["write"], ["read", "read"]])
      expect(
        await body(await requestAccess(base, { name: "pi", label: "test", host: "host", requestedScopes })),
      ).toMatchObject({ error: { code: -32602 } });
    expect(await body(await requestAccess(base, { name: "Bad Name" }))).toMatchObject({ error: { code: -32602 } });
    expect(await body(await enrollmentCall(base, "board_snapshot", {}))).toMatchObject({ error: { code: -32602 } });
    for (const path of ["/auth/enroll", "/auth/invite", "/auth/connect"])
      expect((await call(base, path, { method: "POST", json: {} })).status).toBe(404);
  });

  it.each([
    ["GET", true],
    ["HEAD", true],
    ["OPTIONS", true],
    ["POST", false],
    ["DELETE", false],
  ])("lets another site send an ambient %s: %s", (method, allowed) => {
    const req = new IncomingMessage(new Socket());
    Object.assign(req, { method, headers: { host: "desk", origin: "https://evil.example" } });
    if (allowed) expect(() => rejectCrossSite(req)).not.toThrow();
    else expect(() => rejectCrossSite(req)).toThrow("cross-origin writes are not accepted without a bearer token");
  });

  it("refuses cross-origin writes that ride on WhoIs, but not bearer writes", async () => {
    const { base } = await harness();
    const crossSite = await call(base, "/v1/palette", {
      method: "PUT",
      json: { palette: "black" },
      headers: { origin: "https://evil.example" },
    });
    expect(crossSite.status).toBe(403);
    const sameSite = await call(base, "/v1/palette", {
      method: "PUT",
      json: { palette: "black" },
      headers: { origin: base },
    });
    expect(sameSite.status).toBe(200);
    const token = await enrollAgent(base, ["read", "write"]);
    const agentWrite = await call(base, "/v1/test-card", {
      method: "POST",
      token,
      headers: { origin: "https://elsewhere.example" },
    });
    expect(agentWrite.status).toBe(200);
  });
});

describe("adapters/http/server cards", () => {
  it("never blocks a card write on style: arbitrary HTML and CSS is stored verbatim, never answered with 422", async () => {
    const { base } = await harness();
    const offGuide = [
      "<!doctype html><html><head><style>",
      "body{background:linear-gradient(#ff00ff,#00ff00)!important;color:#333;font-weight:900;height:100vh}",
      ".x{position:fixed;box-shadow:0 0 40px red;font-family:Comic Sans MS}",
      "</style></head><body><marquee>LOUD TITLE CASE 🎉</marquee><table><tr><td bgcolor=red></table></body></html>",
    ].join("");
    const put = (content: string, headers: Record<string, string>) =>
      call(base, "/v1/cards/loud", { method: "PUT", json: { kind: "html", content }, headers });

    const created = await put(offGuide, { "if-none-match": "*", "idempotency-key": "loud-1" });
    expect(created.status).toBe(200);
    const { baseVersion } = await bodyAs<{ readonly baseVersion: string }>(created);
    const revised = await put(`${offGuide}<style>*{color:red}</style>`, {
      "if-match": baseVersion,
      "idempotency-key": "loud-2",
    });
    expect(revised.status).toBe(200);
    expect(await body(await call(base, "/v1/cards/loud?raw=1"))).toMatchObject({
      content: `${offGuide}<style>*{color:red}</style>`,
      rev: 2,
    });

    const rejected = await call(base, "/v1/cards/loud", { method: "PUT", json: { kind: "poem", content: offGuide } });
    expect(rejected.status).toBe(400);
  });

  it("requires a precondition on PUT and honors If-None-Match, If-Match, and Idempotency-Key headers", async () => {
    const { base } = await harness();
    const missing = await call(base, "/v1/cards/doc", { method: "PUT", json: { kind: "md", content: "# a" } });
    expect(missing.status).toBe(400);
    expect((await bodyAs<ErrorBody>(missing)).error.issues).toEqual([
      { path: "baseVersion", message: "missing precondition" },
    ]);

    const create = await call(base, "/v1/cards/doc", {
      method: "PUT",
      json: { kind: "md", content: "# a" },
      headers: { "if-none-match": "*", "idempotency-key": "k1" },
    });
    const created = await bodyAs<Record<string, unknown>>(create);
    expect(created).toMatchObject({ id: "doc", rev: 1, url: "/v1/cards/doc" });
    expect("diagnostics" in created).toBe(false);
    const diagram = await call(base, "/v1/cards/diagram", {
      method: "PUT",
      json: { kind: "md", content: "```mermaid\nnope\n```\n" },
      headers: { "if-none-match": "*", "idempotency-key": "k-diagram" },
    });
    expect(diagram.status).toBe(200);
    expect(await body(diagram)).toMatchObject({
      id: "diagram",
      diagnostics: [{ kind: "mermaid", line: 0, column: 0, source: "nope\n" }],
    });

    const read = await call(base, "/v1/cards/doc");
    const baseVersion = read.headers.get("x-desk-base-version");
    expect(await body(read)).toMatchObject({ content: "# a", baseVersion });

    const stale = await call(base, "/v1/cards/doc", {
      method: "PUT",
      json: { kind: "md", content: "# b", idempotencyKey: "k2" },
      headers: { "if-match": `sha256:${"0".repeat(64)}` },
    });
    expect(stale.status).toBe(409);
    expect((await bodyAs<ErrorBody>(stale)).error.currentBaseVersion).toBe(baseVersion);

    const update = await call(base, "/v1/cards/doc", {
      method: "PUT",
      json: { kind: "md", content: "# b" },
      headers: { "if-match": `"${baseVersion}"`, "idempotency-key": "k3" },
    });
    expect(await body(update)).toMatchObject({ rev: 2 });
  });

  it.each([
    ["VERSION", 200],
    ['"VERSION"', 200],
    ['W/"VERSION"', 200],
    ["W/VERSION", 200],
    ['x"VERSION"', 400],
    ['"VERSION"x', 400],
    ['"VERSION", "other"', 400],
    ['""', 400],
  ])("answers a write with If-Match: %s with %i", async (ifMatch, status) => {
    const card = makeCard("hero");
    const { base } = await harness({ cards: [card] });
    const read = await call(base, "/v1/cards/hero");
    const version = read.headers.get("x-desk-base-version") ?? "";
    const write = await call(base, "/v1/cards/hero", {
      method: "PUT",
      json: { kind: "md", content: "# new", idempotencyKey: "k" },
      headers: { "if-match": ifMatch.replace("VERSION", version) },
    });
    expect(write.status).toBe(status);
    const saved = (await call(base, "/v1/cards/hero")).headers.get("x-desk-base-version");
    expect(saved === version).toBe(status !== 200);
  });

  it.each([
    ["GET", "/v1/cards/%zz", undefined, "malformed path parameter"],
    ["GET", "/v1/cards/hero/history?limit=0", undefined, "history query failed validation"],
    ["PUT", "/v1/cards/hero", {}, "send If-Match: <baseVersion> to update, or If-None-Match: * to create"],
    ["POST", "/v1/cards/revert", {}, "revert failed validation"],
  ])("%s %s explains why it was refused", async (method, path, json, message) => {
    const { base } = await harness({ cards: [makeCard("hero")] });
    const res = await call(base, path, { method, json });
    expect(res.status).toBe(400);
    expect((await bodyAs<ErrorBody>(res)).error.message).toBe(message);
  });

  it("commits arbitrary agent HTML, Markdown, diffs, and optional Sideshow kits without blocking lint", async () => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read", "write"]);
    const put = (id: string, json: Record<string, unknown>) =>
      call(base, `/v1/cards/${id}`, {
        method: "PUT",
        token,
        json: { idempotencyKey: id, ...json },
        headers: { "if-none-match": "*" },
      });
    const html = await put("loud", {
      kind: "html",
      content: '<ul class="tree"><li class="card" style="color:#ff0000">x</li></ul>',
      kits: ["issues"],
    });
    expect(html.status).toBe(200);
    expect(await body(await call(base, "/v1/cards/loud", { token }))).toMatchObject({ kits: ["issues"] });
    const longMd = await put("long", { kind: "md", content: "line\n".repeat(200) });
    expect(longMd.status).toBe(200);
    const longDiff = await put("patch", { kind: "diff", content: "+x\n".repeat(300) });
    expect(longDiff.status).toBe(200);
    const badKit = await put("bad-kit", { kind: "html", content: "<p>x</p>", kits: ["nope"] });
    expect(badKit.status).toBe(400);
  });

  it("settles autofit heights over PATCH without touching card history", async () => {
    const { base } = await harness();
    await call(base, "/v1/cards/note", {
      method: "PUT",
      json: { kind: "md", content: "# hi", idempotencyKey: "n1" },
      headers: { "if-none-match": "*" },
    });
    const patch = (json: Record<string, unknown>) => call(base, "/v1/cards/note/frame", { method: "PATCH", json });
    expect(await body(await patch({ h: 301, reason: "autofit" }))).toMatchObject({
      frame: { h: 304, heightMode: "auto" },
    });
    expect(await body(await patch({ h: 500 }))).toMatchObject({ frame: { h: 500, heightMode: "fixed" } });
    expect(await body(await patch({ h: 200, reason: "autofit" }))).toMatchObject({ frame: { h: 500 } });
    expect((await patch({ reason: "nudge" })).status).toBe(400);
    expect(await body(await patch({ x: 3, reason: "manual" }))).toMatchObject({ frame: { x: 3, h: 500 } });
  });

  it("serves a card as portable Markdown, uncapped, linking html cards to their board's live render", async () => {
    const long = "y".repeat(9_000);
    const { base } = await harness({
      cards: [
        makeCard("notes", { kind: "md", content: `# Notes\n\n${long}` }),
        makeCard("hero", { title: "Hero", content: "<main>hello</main>" }),
      ],
    });
    const notes = await call(base, "/v1/cards/notes/markdown");
    expect(notes.status).toBe(200);
    expect(notes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(notes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await notes.text()).toBe(`# Notes\n\n${long}\n`);
    expect(await (await call(base, "/v1/cards/notes/markdown")).text()).toBe(`# Notes\n\n${long}\n`);
    expect(await (await call(base, "/v1/cards/hero/markdown")).text()).toBe(
      `## Hero\n\n[Open live card](${SANDBOX_ORIGIN}/s/hero)\n\n> hello\n`,
    );
    const missing = await call(base, "/v1/cards/nope/markdown");
    expect(missing.status).toBe(404);
    expect(await bodyAs<ErrorBody>(missing)).toMatchObject({ error: { message: "card nope not found" } });
    expect((await call(base, "/v1/cards/Bad%20Id/markdown")).status).toBe(400);
    expect((await call(base, "/v1/cards/hero/markdown", { method: "POST" })).status).toBe(404);
  });

  it("serves raw content, PNGs, history, and validates ids", async () => {
    const { base, capture } = await harness({ cards: [makeCard("hero", { content: "y".repeat(9_000) })] });
    expect(await body(await call(base, "/v1/cards/hero"))).toMatchObject({ truncated: true });
    for (const [flag, truncated] of [
      ["1", false],
      ["true", false],
      ["", true],
      ["0", true],
    ])
      expect(await body(await call(base, `/v1/cards/hero?raw=${flag}`))).toMatchObject({ truncated });
    const png = await call(base, "/v1/cards/hero?png=1");
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(
      Buffer.from(await png.arrayBuffer())
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
    const small = await call(base, "/v1/cards/hero?png=1&scale=0.3");
    expect(Buffer.from(await small.arrayBuffer()).toString()).toContain("@0.3");
    const recolored = await call(base, "/v1/cards/hero?png=1&palette=peach");
    expect(Buffer.from(await recolored.arrayBuffer()).toString()).toContain("card:hero:peach");
    const badPalette = await call(base, "/v1/cards/hero?png=1&palette=beige");
    expect([badPalette.status, await badPalette.text()]).toEqual([
      400,
      expect.stringContaining("palette must be one of light, peach, black, night, claude"),
    ]);
    for (const size of ["", "640", "x480", "1234567x1", "1x1234567", "640x480px", "a640x480"]) {
      const refused = await call(base, `/v1/cards/hero?png=1&size=${size}`);
      expect([refused.status, await refused.text()]).toEqual([400, expect.stringContaining("size must be")]);
    }
    expect((await call(base, "/v1/cards/hero?png=1&size=123x45")).status).toBe(200);
    expect(capture.cardSizes.at(-1)).toBe("123x45");
    for (const scale of ["3", "", "big"]) {
      const refused = await call(base, `/v1/cards/hero?png=1&scale=${scale}`);
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("scale must be one of 0.3, 0.5, 1, 2");
    }
    expect(await body(await call(base, "/v1/cards/hero/history"))).toMatchObject({
      id: "hero",
      revisions: [{ rev: 1 }],
    });
    expect((await call(base, "/v1/cards/hero/history?limit=0")).status).toBe(400);
    const badId = await call(base, "/v1/cards/BAD!");
    expect(badId.status).toBe(400);
    expect((await bodyAs<ErrorBody>(badId)).error).toMatchObject({
      message: "invalid card id",
      issues: [{ path: "id", message: "expected a card id" }],
    });
    expect((await call(base, "/v1/cards/ghost")).status).toBe(404);
    expect((await call(base, "/v1/cards/ghost/history")).status).toBe(404);
  });

  it("answers an unchanged card PNG with 304 before rendering it", async () => {
    const main = makeCard("main");
    const inst = makeCard("inst", { component: cid("main"), content: instanceContent({ source: "main", values: {} }) });
    const { base, capture } = await harness({ cards: [makeCard("hero"), main, inst] });
    const fetchPng = async (path: string, etag: string | null = null) => {
      const res = await call(base, `/v1/cards/${path}`, { headers: etag === null ? {} : { "if-none-match": etag } });
      await res.arrayBuffer();
      return { status: res.status, etag: res.headers.get("etag"), cache: res.headers.get("cache-control") };
    };
    const first = await fetchPng("hero?png=1");
    expect(first).toMatchObject({
      status: 200,
      etag: expect.stringMatching(/^"[\w-]{22}"$/),
      cache: "private, no-cache",
    });
    expect(await fetchPng("hero?png=1", first.etag)).toEqual({ ...first, status: 304 });
    expect(capture.renders).toHaveLength(1);
    for (const changed of ["palette=peach", "scale=0.5", "size=123x45"])
      expect((await fetchPng(`hero?png=1&${changed}`, first.etag)).status).toBe(200);
    expect(capture.renders).toHaveLength(4);

    const put = (id: string, content: string, baseVersion: string) =>
      call(base, `/v1/cards/${id}`, {
        method: "PUT",
        json: { kind: "html", content },
        headers: { "if-match": baseVersion, "idempotency-key": `${id}-2` },
      });
    expect((await put("hero", "<main>new</main>", makeCard("hero").baseVersion)).status).toBe(200);
    expect((await fetchPng("hero?png=1", first.etag)).status).toBe(200);
    const instance = await fetchPng("inst?png=1");
    expect((await put("main", "<main>new</main>", main.baseVersion)).status).toBe(200);
    expect((await fetchPng("inst?png=1", instance.etag)).status).toBe(200);
    expect(capture.renders).toHaveLength(7);

    capture.status = "offline";
    const failed = await fetchPng("hero?png=1&scale=2");
    expect([failed.status, failed.etag]).toEqual([503, null]);
    capture.status = "ready";
    expect((await fetchPng("hero?png=1&scale=2")).status).toBe(200);
    expect(capture.renders).toHaveLength(8);
  });

  it("binds layout retries to the writable human and the Board version", async () => {
    const { base } = await harness({ cards: [makeCard("hero")] });
    const snapshot = await call(base, "/v1/board");
    const instance = snapshot.headers.get("X-Draugh-Layout-Owner");
    expect(instance).toBeTruthy();
    const { seq } = await bodyAs<{ seq: number }>(snapshot);
    const patch = (layoutGuard: object) =>
      call(base, "/v1/cards/hero/frame", { method: "PATCH", json: { x: 92, layoutGuard } });
    const draw = (layoutGuard: object) =>
      call(base, "/v1/board/canvas", {
        method: "PUT",
        json: { upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [], layoutGuard },
      });
    for (const send of [patch, draw]) {
      const conflict = await send({ instance: "someone@else" });
      expect(conflict.status).toBe(409);
      expect((await bodyAs<ErrorBody>(conflict)).error.message).toBe("Layout changed");
      expect((await send({ instance, seq: seq + 1 })).status).toBe(409);
    }
    const placed = await bodyAs<{ frame: object; seq: number }>(await patch({ instance, seq }));
    expect(placed.frame).toMatchObject({ x: 92 });
    expect(placed.frame).not.toHaveProperty("layoutGuard");
    expect((await draw({ instance, seq })).status).toBe(409);
    expect((await draw({ instance, seq: placed.seq })).status).toBe(200);
    expect((await patch({ instance })).status).toBe(200);
  });

  it("patches frames from the web canvas payload and reverts by sha", async () => {
    const { base } = await harness({ cards: [makeCard("hero")] });
    const moved = await call(base, "/v1/cards/hero/frame", {
      method: "PATCH",
      json: { x: 12, y: 34, w: 640, h: 480, zIndex: 3 },
    });
    expect(await body(moved)).toMatchObject({ frame: { x: 12, y: 34, zIndex: 3 } });
    const keyed = await call(base, "/v1/cards/hero/frame", { method: "PATCH", json: { zIndex: "a0" } });
    expect(keyed.status).toBe(400);
    expect(await body(keyed)).toMatchObject({ error: { message: "frame patch failed validation" } });
    expect((await call(base, "/v1/cards/ghost/frame", { method: "PATCH", json: { x: 1 } })).status).toBe(404);
    const [first] = (
      await bodyAs<{ readonly revisions: ReadonlyArray<{ readonly sha: string }> }>(
        await call(base, "/v1/cards/hero/history"),
      )
    ).revisions;
    const revert = await call(base, "/v1/cards/revert", {
      method: "POST",
      json: { cardId: "hero", targetSha: first?.sha },
      headers: { "idempotency-key": "r1" },
    });
    expect(revert.status).toBe(200);
  });

  it("points board cards at their sandbox render URL and mirrors open marks for the web UI", async () => {
    const card = makeCard("hero");
    const { base } = await harness({
      cards: [card],
      marks: [makeMark("m1", { target: { cardId: card.id, x: 0, y: 0, w: 5, h: 5 } })],
    });
    const board = await bodyAs<BoardBody>(await call(base, "/v1/board?since=0"));
    expect(board.cards).toEqual([
      expect.objectContaining({ id: "hero", url: `${SANDBOX_ORIGIN}/s/hero`, apiUrl: "/v1/cards/hero", openMarks: 1 }),
    ]);
    expect(board.marks).toEqual(board.openMarks);
    expect(board.marks).toEqual([expect.objectContaining({ id: "m1" })]);
  });
});

describe("adapters/http/server palette, marks, webhooks", () => {
  it("switches the palette on both the canonical path and the web UI alias", async () => {
    const { base } = await harness();
    expect(await body(await call(base, "/v1/palette", { method: "PUT", json: { palette: "black" } }))).toMatchObject({
      palette: "black",
    });
    expect(
      await body(await call(base, "/v1/board/palette", { method: "PUT", json: { palette: "light" } })),
    ).toMatchObject({ palette: "light" });
    expect((await call(base, "/v1/palette", { method: "PUT", json: { palette: "neon" } })).status).toBe(400);
  });

  it("replaces the human canvas for humans: 200 round-trip, 400 invalid or over the cap, 403 agents", async () => {
    const { base, bus } = await harness();
    const ink = [
      { id: "s1", kind: "stroke", seed: 1, points: [[1, 2, 0.5]], size: 4 },
      { id: "a1", kind: "arrow", seed: 2, x1: 0, y1: 0, x2: 9, y2: 9, routing: "elbow", strokeStyle: "smooth" },
      { id: "t1", kind: "text", seed: 3, x: 0, y: 0, text: "Persist me", size: 20 },
    ];
    const frames = [{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 100, h: 80 }];
    const saved = await call(base, "/v1/board/canvas", { method: "PUT", json: { ink, frames } });
    expect(saved.status).toBe(200);
    expect(await body(saved)).toEqual({ seq: 1 });
    expect(bus.log.at(-1)).toMatchObject({ type: "canvas.updated", seq: 1 });
    expect(await body(await call(base, "/v1/board"))).toMatchObject({ ink, frames });
    const changes = {
      upsertShapes: [{ ...ink[2], text: "Edited" }],
      upsertFrames: [],
      deleteShapeIds: ["s1"],
      deleteFrameIds: [],
    };
    const edited = await call(base, "/v1/board/canvas", { method: "PUT", json: changes });
    expect(await body(edited)).toEqual({ seq: 2 });
    expect(await body(await call(base, "/v1/board"))).toMatchObject({
      ink: [ink[1], { id: "t1", text: "Edited" }],
      frames,
    });
    const { deleteFrameIds: _, ...partial } = changes;
    expect((await call(base, "/v1/board/canvas", { method: "PUT", json: partial })).status).toBe(400);
    const bad = { ink: [{ id: "x", kind: "blob", seed: 1 }], frames: [] };
    expect((await call(base, "/v1/board/canvas", { method: "PUT", json: bad })).status).toBe(400);
    const tooMany = { ink: [], frames: Array.from({ length: 201 }, (_, i) => ({ ...frames[0], id: `f${i}` })) };
    expect((await call(base, "/v1/board/canvas", { method: "PUT", json: tooMany })).status).toBe(400);
    const tooManyShapes = { ink: Array.from({ length: 2001 }, (_, i) => ({ ...ink[2], id: `t${i}` })), frames: [] };
    expect((await call(base, "/v1/board/canvas", { method: "PUT", json: tooManyShapes })).status).toBe(400);
    const atCap = { ink: tooManyShapes.ink.slice(0, 2000), frames: tooMany.frames.slice(0, 200) };
    expect((await call(base, "/v1/board/canvas", { method: "PUT", json: atCap })).status).toBe(200);
    const token = await enrollAgent(base, ["read", "write"]);
    const forbidden = await call(base, "/v1/board/canvas", { method: "PUT", token, json: { ink: [], frames: [] } });
    expect(forbidden.status).toBe(403);
    expect(await bodyAs<ErrorBody>(forbidden)).toMatchObject({ error: { code: "forbidden" } });
  });

  it("lets edit agents mutate the canvas and anyone with read query annotations", async () => {
    const { base, bus } = await harness({
      cards: [makeCard("hero")],
      marks: [
        makeMark("m1", { target: { cardId: cid("hero"), x: 0, y: 0, w: 1, h: 1 } }),
        makeMark("m2", { status: "resolved", target: { cardId: cid("hero"), x: 0, y: 0, w: 1, h: 1 } }),
      ],
    });
    const token = await enrollAgent(base, ["read", "edit"]);
    const mutated = await call(base, "/v1/board/canvas", {
      method: "PATCH",
      token,
      json: {
        upsertShapes: [
          { id: "r1", kind: "rect", x1: 700, y1: 0, x2: 800, y2: 100, color: "#f43f5e" },
          {
            kind: "arrow",
            x1: 0,
            y1: 0,
            x2: 0,
            y2: 0,
            routing: "elbow",
            startBinding: { targetKind: "card", targetId: "hero", anchor: "e" },
            endBinding: { targetKind: "shape", targetId: "r1", anchor: "w" },
          },
        ],
        upsertFrames: [{ id: "f1", name: "Group", x: -10, y: -10, w: 900, h: 600 }],
      },
    });
    expect(mutated.status).toBe(200);
    expect(await body(mutated)).toMatchObject({
      ink: [
        { id: "r1", color: "#2f3cff" },
        { id: "sh-2", x1: 640, y1: 240, x2: 700, y2: 50, color: "#2f3cff" },
      ],
      frames: [{ id: "f1" }],
      seq: 2,
    });
    expect(bus.log.at(-1)).toMatchObject({ type: "canvas.updated", seq: 2 });
    const bad = await call(base, "/v1/board/canvas", {
      method: "PATCH",
      token,
      json: { patchShapes: [{ id: "nope" }] },
    });
    expect(bad.status).toBe(404);
    expect(
      (await call(base, "/v1/board/canvas", { method: "PATCH", token, json: { upsertShapes: [{}] } })).status,
    ).toBe(400);
    const all = await bodyAs<{ marks: ReadonlyArray<{ id: string }>; frames: unknown }>(
      await call(base, "/v1/annotations", { token }),
    );
    expect(all.marks.map((m) => m.id)).toEqual(["m1"]);
    expect(all.frames).toEqual([
      { id: "f1", name: "Group", x: -10, y: -10, w: 900, h: 600, cardIds: ["hero"], shapeIds: ["r1", "sh-2"] },
    ]);
    const around = await bodyAs<{ marks: ReadonlyArray<{ id: string }>; shapes: ReadonlyArray<{ id: string }> }>(
      await call(base, "/v1/annotations?cardId=hero&includeResolved=1", { token }),
    );
    expect(around.marks.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(around.shapes.map((s) => s.id)).toEqual(["sh-2"]);
    const unresolved = await bodyAs<{ marks: ReadonlyArray<{ id: string }> }>(
      await call(base, "/v1/annotations?cardId=hero&includeResolved=0", { token }),
    );
    expect(unresolved.marks.map((m) => m.id)).toEqual(["m1"]);
    const invalid = await call(base, "/v1/annotations?cardId=Bad!", { token });
    expect(invalid.status).toBe(400);
    expect((await bodyAs<ErrorBody>(invalid)).error.message).toBe("annotations query failed validation");
    const reader = await enrollAgent(base, ["read"], "reader");
    expect((await call(base, "/v1/board/canvas", { method: "PATCH", token: reader, json: {} })).status).toBe(403);
  });

  it("answers a retried mark with the one it made before, without a second event", async () => {
    const { base, bus } = await harness();
    const post = async (key: string, text: string) => {
      const res = await call(base, "/v1/marks", {
        method: "POST",
        headers: { "idempotency-key": key },
        json: { text, anchor: { x: 0, y: 0 } },
      });
      return await bodyAs<{ id: string; text: string }>(res);
    };
    const first = await post("local-1", "first");
    expect(await post("local-1", "typed since")).toEqual(first);
    expect((await post("local-2", "other")).id).not.toBe(first.id);
    expect(bus.log.map((event) => event.type)).toEqual(["mark.created", "mark.created"]);
  });

  it("creates a mark from the web pen's CreateMarkRequest and rejects the retired MarkDraft body", async () => {
    const { base } = await harness({ cards: [makeCard("hero")] });
    const res = await call(base, "/v1/marks", {
      method: "POST",
      headers: { "idempotency-key": "draft-1" },
      json: {
        text: "tighten\ntoo loud",
        target: { cardId: "hero", x: 5, y: 10, w: 65, h: 50 },
        anchor: { x: 70, y: 10 },
        strokes: [
          {
            id: "s1",
            size: 4,
            points: [
              { x: 10, y: 20, pressure: 0.5 },
              { x: 30, y: 60, pressure: 1 },
            ],
          },
        ],
        shapes: [{ id: "r1", shape: "ellipse", x: 5, y: 15, w: 45, h: 25, seed: 8, hachure: true }],
      },
    });
    expect(res.status).toBe(201);
    expect(await body(res)).toMatchObject({
      text: "tighten\ntoo loud",
      target: { cardId: "hero", x: 5, y: 10, w: 65, h: 50 },
      anchor: { x: 70, y: 10 },
      strokeCount: 1,
      shapeCount: 1,
    });
    const draft = await call(base, "/v1/marks", {
      method: "POST",
      json: { cardId: "hero", shapes: [{ id: "s1", kind: "stroke", seed: 1, points: [[10, 20, 0.5]], size: 4 }] },
    });
    expect(draft.status).toBe(400);
    expect(await body(draft)).toMatchObject({ error: { message: "mark failed validation" } });
    const pinned = await call(base, "/v1/marks", {
      method: "POST",
      json: { cardId: "hero", text: "pinned wins", target: { ref: { kind: "card", id: "hero" } } },
    });
    expect(pinned.status).toBe(201);
  });

  it("long-polls GET /v1/marks?wait for undelivered marks, delivering each once and timing out empty", async () => {
    const { base, desk } = await harness({ marks: [makeMark("m1", { seq: 1 })] });
    const token = await enrollAgent(base, ["read"]);
    expect(await body(await call(base, "/v1/marks?wait=5", { token }))).toMatchObject({
      items: [{ id: "m1" }],
      nextSeq: 1,
    });
    for (const wait of ["0.05", "abc", "-3", ""]) {
      expect(await body(await call(base, `/v1/marks?wait=${wait}`, { token }))).toEqual({ items: [], nextSeq: 1 });
    }
    const waiting = call(base, "/v1/marks?wait=5", { token });
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    await call(base, "/v1/marks", {
      method: "POST",
      json: {
        text: "later",
        target: { cardId: null, x: 0, y: 0, w: 1, h: 1 },
        anchor: { x: 0, y: 0 },
        strokes: [],
        shapes: [],
      },
    });
    expect(await body(await waiting)).toMatchObject({ items: [{ id: "m2", text: "later" }], nextSeq: 2 });
    expect(desk.getHeldConnections()).toBe(0);
  });

  it("releases a GET /v1/marks?wait slot as soon as the client disconnects", async () => {
    const { base, desk } = await harness();
    const abandoned = new AbortController();
    const waiting = call(base, "/v1/marks?wait=30", { signal: abandoned.signal }).catch(() => null);
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    abandoned.abort();
    expect(await waiting).toBeNull();
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
  });

  it("accepts canonical marks and runs list, crop, reply, and resolve", async () => {
    const { base } = await harness({ cards: [makeCard("hero")] });
    const created = await call(base, "/v1/marks", {
      method: "POST",
      json: {
        text: "fix spacing",
        target: { cardId: "hero", x: 0, y: 0, w: 10, h: 10 },
        anchor: { x: 10, y: 0 },
        strokes: [],
        shapes: [],
      },
    });
    const { id } = await bodyAs<{ readonly id: string }>(created);
    expect(id).toMatch(/^m\d+$/);
    expect(await body(await call(base, "/v1/marks?status=open&limit=10"))).toMatchObject({ items: [{ id }] });
    const listed = async (query: string) =>
      (await bodyAs<{ readonly items: ReadonlyArray<unknown> }>(await call(base, `/v1/marks?${query}`))).items;
    expect(await listed("status=resolved")).toEqual([]);
    expect(await listed("cardId=other")).toEqual([]);
    expect(await listed("since=999999")).toEqual([]);
    const tooMany = await call(base, "/v1/marks?limit=500");
    expect(tooMany.status).toBe(400);
    expect(await body(tooMany)).toMatchObject({ error: { message: "marks query failed validation" } });
    const crop = await call(base, `/v1/marks/${id}/crop.png`);
    expect(crop.headers.get("content-type")).toBe("image/png");
    const reply = await call(base, `/v1/marks/${id}/reply`, { method: "POST", json: { status: "working" } });
    expect(await body(reply)).toMatchObject({ mark: { id, seenBy: { "tri@mac": "working" } } });
    expect(await body(await call(base, `/v1/marks/${id}/resolve`, { method: "POST" }))).toMatchObject({
      status: "resolved",
    });
    expect((await call(base, "/v1/marks/m999/crop.png")).status).toBe(404);
    expect((await call(base, "/v1/marks/m999/reply", { method: "POST", json: { status: "seen" } })).status).toBe(404);
    expect((await call(base, "/v1/marks/m999/resolve", { method: "POST" })).status).toBe(404);
    expect((await call(base, "/v1/marks/zzz/resolve", { method: "POST" })).status).toBe(400);
  });

  it("patches sticky notes for humans: 200 merge, 404 unknown, 400 invalid, 403 agents", async () => {
    const { base } = await harness();
    const created = await call(base, "/v1/marks", {
      method: "POST",
      json: {
        text: "",
        tone: "mist",
        noteSize: { w: 260, h: 96 },
        target: { cardId: null, x: 40, y: 50, w: 0, h: 0 },
        anchor: { x: 40, y: 50 },
        strokes: [],
        shapes: [],
      },
    });
    const { id, noteSize } = await bodyAs<{ readonly id: string; readonly noteSize: unknown }>(created);
    expect(noteSize).toEqual({ w: 260, h: 96 });
    const patched = await call(base, `/v1/marks/${id}`, {
      method: "PATCH",
      json: { text: "brainstorm", tone: "butter", anchor: { x: 90, y: 60 } },
    });
    expect(patched.status).toBe(200);
    expect(await body(patched)).toMatchObject({
      id,
      text: "brainstorm",
      tone: "butter",
      anchor: { x: 90, y: 60 },
      target: { cardId: null },
    });
    expect((await call(base, "/v1/marks/m999", { method: "PATCH", json: { text: "x" } })).status).toBe(404);
    expect((await call(base, `/v1/marks/${id}`, { method: "PATCH", json: { tone: "neon" } })).status).toBe(400);
    const resized = await call(base, `/v1/marks/${id}`, { method: "PATCH", json: { noteSize: { w: 340, h: 180 } } });
    expect(await body(resized)).toMatchObject({ id, text: "brainstorm", noteSize: { w: 340, h: 180 } });
    const listed = await bodyAs<{
      readonly items: ReadonlyArray<{ readonly id: string; readonly noteSize?: unknown }>;
    }>(await call(base, "/v1/marks"));
    expect(listed.items.find((m) => m.id === id)?.noteSize).toEqual({ w: 340, h: 180 });
    const tooWide = { method: "PATCH", json: { noteSize: { w: 9000, h: 180 } } } as const;
    expect((await call(base, `/v1/marks/${id}`, tooWide)).status).toBe(400);
    const cleared = await bodyAs<Record<string, unknown>>(
      await call(base, `/v1/marks/${id}`, { method: "PATCH", json: { noteSize: null } }),
    );
    expect("noteSize" in cleared).toBe(false);
    const token = await enrollAgent(base, ["read", "write"]);
    expect((await call(base, `/v1/marks/${id}`, { method: "PATCH", token, json: { text: "x" } })).status).toBe(403);
  });

  it("lets agents post, edit, and resolve their own cobalt notes but never human marks", async () => {
    const { base } = await harness({ cards: [makeCard("a")] });
    const human = await bodyAs<{ readonly id: string }>(
      await call(base, "/v1/marks", { method: "POST", json: { text: "human", anchor: { x: 0, y: 0 } } }),
    );
    const token = await enrollAgent(base, ["read", "write", "edit"]);
    const pinned = await call(base, "/v1/marks", {
      method: "POST",
      token,
      json: { text: "axis clipped", target: { ref: { kind: "card", id: "a" } } },
    });
    expect(pinned.status).toBe(201);
    const note = await bodyAs<{ readonly id: string }>(pinned);
    expect(note).toMatchObject({ authorKind: "agent", target: { cardId: "a", w: 640 }, anchor: { x: 704, y: 204 } });
    const floor = await call(base, "/v1/marks", {
      method: "POST",
      token,
      json: { text: "aside", anchor: { x: 9, y: 9 } },
    });
    expect(await body(floor)).toMatchObject({ authorKind: "agent", target: { cardId: null, x: 9, y: 9 } });
    const edit = { method: "PATCH", token, json: { text: "axis fixed" } } as const;
    expect(await body(await call(base, `/v1/marks/${note.id}`, edit))).toMatchObject({ text: "axis fixed" });
    expect((await call(base, `/v1/marks/${human.id}`, edit)).status).toBe(403);
    expect((await call(base, `/v1/marks/${human.id}/resolve`, { method: "POST", token })).status).toBe(403);
    const resolved = await call(base, `/v1/marks/${note.id}/resolve`, { method: "POST", token });
    expect(await body(resolved)).toMatchObject({ status: "resolved" });
    const humans = await bodyAs<{ readonly items: ReadonlyArray<{ readonly id: string }> }>(
      await call(base, "/v1/marks?authorKind=human", { token }),
    );
    expect(humans.items.map((m) => m.id)).toEqual([human.id]);
    expect((await call(base, "/v1/marks?authorKind=robot", { token })).status).toBe(400);
  });

  it("lays out callouts and highlights on POST /v1/canvas/annotate", async () => {
    const { base } = await harness({ cards: [makeCard("a")] });
    const token = await enrollAgent(base, ["read", "write", "edit"]);
    const callout = await call(base, "/v1/canvas/annotate", {
      method: "POST",
      token,
      json: { kind: "callout", target: { kind: "card", id: "a" }, text: "hot path" },
    });
    expect(callout.status).toBe(200);
    expect(await body(callout)).toMatchObject({
      annotation: { id: "an-1", kind: "callout", side: "right", shapeIds: ["an-1-label", "an-1-arrow"] },
    });
    const bad = await call(base, "/v1/canvas/annotate", {
      method: "POST",
      token,
      json: { kind: "highlight", targets: [] },
    });
    expect(bad.status).toBe(400);
    const readOnly = await enrollAgent(base, ["read"], "reader");
    const denied = {
      method: "POST",
      token: readOnly,
      json: { kind: "highlight", targets: [{ kind: "card", id: "a" }] },
    };
    expect((await call(base, "/v1/canvas/annotate", denied)).status).toBe(403);
  });

  it("deletes cards for humans with their edges: 200, 404 unknown, 403 agents", async () => {
    const { base, bus } = await harness({ cards: [makeCard("a"), makeCard("b")] });
    const placed = await call(base, "/v1/cards/b/frame", {
      method: "PATCH",
      json: { edges: [{ from: "a", to: "b" }] },
    });
    expect(placed.status).toBe(200);
    const token = await enrollAgent(base, ["read", "write"]);
    const forbidden = await call(base, "/v1/cards/a", { method: "DELETE", token });
    expect(forbidden.status).toBe(403);
    expect(await bodyAs<ErrorBody>(forbidden)).toMatchObject({ error: { code: "forbidden" } });

    const deleted = await call(base, "/v1/cards/a", { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(await body(deleted)).toEqual({ deleted: true, seq: 3 });
    expect(bus.log.at(-1)).toMatchObject({ type: "card.deleted", cardId: "a" });
    const board = await bodyAs<{ readonly cards: ReadonlyArray<{ readonly id: string }>; readonly edges: unknown }>(
      await call(base, "/v1/board"),
    );
    expect(board.cards.map((c) => c.id)).toEqual(["b"]);
    expect(board.edges).toEqual([]);
    expect((await call(base, "/v1/cards/a", { method: "DELETE" })).status).toBe(404);
    expect((await call(base, "/v1/cards/a")).status).toBe(404);
  });

  it("places instances of a component card and explains a bad request", async () => {
    const controls = [{ key: "on", label: "On", type: "toggle", default: false }];
    const content = `<script type="application/json" id="draugh-props">${JSON.stringify({ controls })}</script>`;
    const { base, bus } = await harness({ cards: [makeCard("switch", { kind: "html", content })] });
    const place = (json: unknown, id = "switch") => call(base, `/v1/cards/${id}/instances`, { method: "POST", json });
    const placed = await place({ instances: [{ values: { on: true } }], idempotencyKey: "i1" });
    expect(placed.status).toBe(200);
    expect(await body(placed)).toMatchObject({ cards: [{ title: "On true · switch" }] });
    expect((await place({ instances: [{}], idempotencyKey: "i2" }, "zz")).status).toBe(404);
    const bad = await place({ instances: [] });
    expect(bad.status).toBe(400);
    expect(await bodyAs<ErrorBody>(bad)).toMatchObject({ error: { message: "instances failed validation" } });
    const written = bus.log.length;
    const long = { instances: [{}, { values: { ["k".repeat(41)]: true } }], idempotencyKey: "i3" };
    expect((await place(long)).status).toBe(400);
    expect(bus.log).toHaveLength(written);
  });

  it("forks, connects, draws, and focuses over the canvas routes", async () => {
    const { base, bus } = await harness({ cards: [makeCard("a"), makeCard("b")] });
    const forked = await call(base, "/v1/cards/a/fork", {
      method: "POST",
      json: { id: "a-2", title: "A2" },
      headers: { "idempotency-key": "f1" },
    });
    expect(forked.status).toBe(200);
    expect(await body(forked)).toMatchObject({ id: "a-2", title: "A2", frame: { x: 760, y: 0 } });
    expect((await call(base, "/v1/cards/zz/fork", { method: "POST", json: { idempotencyKey: "f2" } })).status).toBe(
      404,
    );
    const badFork = await call(base, "/v1/cards/a/fork", { method: "POST", json: {} });
    expect(badFork.status).toBe(400);
    expect(await bodyAs<ErrorBody>(badFork)).toMatchObject({ error: { message: "fork failed validation" } });
    const badEdge = await call(base, "/v1/edges", { method: "POST", json: { from: "a" } });
    expect(await bodyAs<ErrorBody>(badEdge)).toMatchObject({ error: { message: "edge failed validation" } });

    const connected = await call(base, "/v1/edges", { method: "POST", json: { from: "b", to: "a" } });
    expect(await bodyAs<{ readonly edges: unknown }>(connected)).toMatchObject({
      edges: [
        { from: "a", to: "a-2" },
        { from: "b", to: "a" },
      ],
    });
    const removed = await call(base, "/v1/edges", {
      method: "DELETE",
      json: { from: "b", to: "a", action: "connect" },
    });
    expect(await bodyAs<{ readonly edges: unknown }>(removed)).toMatchObject({ edges: [{ from: "a", to: "a-2" }] });

    const drawn = await call(base, "/v1/canvas/primitives", {
      method: "POST",
      json: { primitives: [{ kind: "rect", x: 0, y: 0, w: 10, h: 10 }] },
    });
    expect(await body(drawn)).toMatchObject({ primitives: [{ id: "p1", kind: "rect", color: "#2f3cff" }] });
    const board = await bodyAs<{ readonly primitives: ReadonlyArray<unknown> }>(await call(base, "/v1/board"));
    expect(board.primitives).toHaveLength(1);
    expect((await call(base, "/v1/canvas/primitives", { method: "POST", json: { action: "nope" } })).status).toBe(400);

    const token = await enrollAgent(base, ["read"]);
    const focused = await call(base, "/v1/viewport/focus", { method: "POST", token, json: { cardId: "b" } });
    expect(await body(focused)).toEqual({ focused: true, cardId: "b", bounds: null });
    const steps = [{ cardId: "b", text: "This one is new" }];
    expect(await body(await call(base, "/v1/pen/explain", { method: "POST", json: { steps } }))).toEqual({ sent: 1 });
    expect((await call(base, "/v1/pen/explain", { method: "POST", token, json: { steps } })).status).toBe(403);
    expect((await call(base, "/v1/edges", { method: "POST", token, json: { from: "a", to: "b" } })).status).toBe(403);
    expect(bus.log.map((e) => e.type)).toEqual([
      "card.written",
      "card.placed",
      "card.placed",
      "canvas.updated",
      "viewport.focus",
      "pen.explain",
    ]);
  });

  it("reserves cards for agents over HTTP and lets a person release them", async () => {
    const { base } = await harness({ cards: [makeCard("a")] });
    const token = await enrollAgent(base, ["read", "edit"]);
    const target = { kind: "card", id: "a" };
    const send = (action: string, auth?: string, holder?: object) =>
      call(base, "/v1/reservations", {
        method: "POST",
        json: { action, target, holder },
        ...(auth ? { token: auth } : {}),
      });
    expect(await body(await send("claim", token))).toMatchObject({ held: true, reservation: { target } });
    const listed = await call(base, "/v1/reservations");
    expect(listed.headers.get("cache-control")).toBe("no-store");
    const { reservations } = (await body(listed)) as { reservations: [{ instance: string; since: string }] };
    expect(reservations).toMatchObject([{ target }]);
    const { instance, since } = reservations[0];
    expect((await send("claim")).status).toBe(403);
    expect((await send("release")).status).toBe(409);
    expect(await body(await send("release", undefined, { instance, since }))).toEqual({
      held: false,
      reservation: null,
    });
    expect((await send("renew", token)).status).toBe(409);
    expect((await send("steal", token)).status).toBe(400);
    expect(await body(await call(base, "/v1/reservations"))).toEqual({ reservations: [] });
  });

  it("registers and deletes tailnet webhooks", async () => {
    const { base } = await harness();
    const created = await call(base, "/v1/webhooks", {
      method: "POST",
      json: { url: "http://100.64.0.9:9000/hook", events: ["mark.created"] },
    });
    expect(created.status).toBe(201);
    const { id, secret } = await bodyAs<{ readonly id: string; readonly secret: string }>(created);
    expect(secret).toEqual(expect.any(String));
    expect(await body(await call(base, `/v1/webhooks/${id}`, { method: "DELETE" }))).toEqual({ deleted: true });
    expect((await call(base, `/v1/webhooks/${id}`, { method: "DELETE" })).status).toBe(404);
    const outside = await call(base, "/v1/webhooks", {
      method: "POST",
      json: { url: "https://example.com/hook", events: ["mark.created"] },
    });
    expect(outside.status).toBe(400);
  });
});

describe("adapters/http/server edge bounds", () => {
  it("returns 413 for a declared oversized body", async () => {
    const { base } = await harness();
    const res = await call(base, "/v1/palette", { method: "PUT", body: "x".repeat(MAX_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(await body(res)).toMatchObject({ error: { code: "payload_too_large" } });
  });

  it("returns 413 for an oversized chunked body", async () => {
    const { base } = await harness();
    const status = await new Promise<number | undefined>((done, fail) => {
      const req = httpRequest(
        `${base}/v1/palette`,
        { method: "PUT", headers: { "transfer-encoding": "chunked" } },
        (res) => {
          res.resume();
          done(res.statusCode);
        },
      );
      req.on("error", fail);
      const chunk = Buffer.alloc(1024 * 1024, 120);
      for (let sent = 0; sent <= MAX_BODY_BYTES; sent += chunk.byteLength) req.write(chunk);
      req.end();
    });
    expect(status).toBe(413);
  });

  it.each([
    ["declared", `Content-Length: ${MAX_BODY_BYTES + 1}`, "", ""],
    ["chunked", "Transfer-Encoding: chunked", `${(MAX_BODY_BYTES + 1).toString(16)}\r\n`, "\r\n0\r\n\r\n"],
  ])("answers the next request on a connection after a %s oversized body", async (_kind, header, before, after) => {
    const { desk } = await harness();
    const socket = connect((desk.server.address() as AddressInfo).port, "127.0.0.1");
    socket.setEncoding("utf8");
    socket.write(`PUT /v1/palette HTTP/1.1\r\nHost: desk\r\n${header}\r\n\r\n${before}`);
    socket.write(Buffer.alloc(MAX_BODY_BYTES + 1, 32));
    socket.write(`${after}GET /health HTTP/1.1\r\nHost: desk\r\nConnection: close\r\n\r\n`);
    let raw = "";
    for await (const chunk of socket) raw += String(chunk);
    expect(raw.match(/HTTP\/1\.1 \d+/g)).toEqual(["HTTP/1.1 413", "HTTP/1.1 200"]);
  });

  it("stops waiting for a body when the client disconnects mid-upload, and keeps serving", async () => {
    const { base, desk } = await harness();
    const reads: Array<Promise<unknown>> = [];
    const server = createServer((req) => {
      reads.push(readBodyBytes(req).catch((err: unknown) => err));
    });
    listening.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    for (const target of [server, desk.server]) {
      const socket = connect((target.address() as AddressInfo).port, "127.0.0.1");
      const received = once(target, "request");
      socket.write("PUT /v1/palette HTTP/1.1\r\nHost: desk\r\nContent-Length: 100\r\n\r\npartial");
      await received;
      socket.destroy();
      await once(socket, "close");
    }
    expect(reads).toHaveLength(1);
    expect(await reads[0]).toMatchObject({ code: "ECONNRESET" });
    expect((await call(base, "/health")).status).toBe(200);
  });

  it("reads anything but a JSON object as an empty record", () => {
    expect(jsonRecordOf({ a: 1 })).toEqual({ a: 1 });
    for (const value of [[1], "text", 1, null]) expect(jsonRecordOf(value)).toEqual({});
  });

  it("names nested fields with dots in validation issues", async () => {
    const { base } = await harness();
    const res = await call(base, "/v1/marks", { method: "POST", json: { text: "x", anchor: { x: "left", y: 0 } } });
    expect(res.status).toBe(400);
    expect((await bodyAs<ErrorBody>(res)).error.issues).toMatchObject([{ path: "anchor.x" }]);
  });

  it("returns 400 for malformed JSON", async () => {
    const { base } = await harness();
    const res = await call(base, "/v1/palette", {
      method: "PUT",
      body: "{nope",
      headers: { "content-type": "application/json" },
    });
    expect(await body(res)).toEqual({
      error: { code: "bad_request", message: "request body is not valid JSON", issues: [] },
    });
  });

  it("treats an array body as empty and names the request when validation fails", async () => {
    const { base } = await harness();
    expect((await call(base, "/v1/feedback/submit", { method: "POST", json: [{ message: 1 }] })).status).toBe(200);
    for (const text of ["", " ", "[]"]) {
      const res = await call(base, "/auth/deny", { method: "POST", body: text });
      expect(res.status).toBe(400);
      expect(await body(res)).toMatchObject({ error: { message: "POST /auth/deny body failed validation" } });
    }
  });

  it("ignores a blank Idempotency-Key header and keeps the key in the body", async () => {
    const { base } = await harness({ cards: [makeCard("hero")] });
    const write = () =>
      call(base, "/v1/cards/hero/fork", {
        method: "POST",
        headers: { "Idempotency-Key": " " },
        json: { idempotencyKey: "body-key" },
      });
    expect((await write()).status).toBe(200);
  });

  it.each(["-1", "1.5", "abc", ""])("rejects ?seq=%s as a review seq", async (seq) => {
    const { base } = await harness();
    const res = await call(base, `/v1/feedback/status?seq=${seq}`);
    expect(res.status).toBe(400);
    expect(await body(res)).toMatchObject({ error: { message: "expected positive review seq" } });
  });

  it("caps held SSE streams and enrollment long-polls at MAX_HOLD_CONNECTIONS with 503 + Retry-After", async () => {
    const { base, desk } = await harness();
    const controllers = Array.from({ length: MAX_HOLD_CONNECTIONS }, () => new AbortController());
    // why: undici cancels a streaming Response once it is garbage collected, so hold on to them.
    const streams = await Promise.all(controllers.map((c) => call(base, "/v1/stream", { signal: c.signal })));
    expect(streams.every((res) => res.status === 200)).toBe(true);
    expect(desk.getHeldConnections()).toBe(MAX_HOLD_CONNECTIONS);
    expect(await body(await call(base, "/health"))).toMatchObject({ heldConnections: MAX_HOLD_CONNECTIONS });

    const overflow = await call(base, "/v1/stream");
    expect(overflow.status).toBe(503);
    expect(overflow.headers.get("retry-after")).toBe("5");
    expect(await body(overflow)).toMatchObject({ error: { code: "unavailable" } });
    const poll = await claimAccess(base, "enr-1", 30);
    expect(poll.status).toBe(503);
    expect((await claimAccess(base, "enr-1")).status).toBe(404);

    expect(streams).toHaveLength(MAX_HOLD_CONNECTIONS);
    for (const c of controllers) c.abort();
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
    expect((await claimAccess(base, "enr-404", 1)).status).toBe(404);
    expect(desk.getHeldConnections()).toBe(0);
  });
});

describe("adapters/http/server SSE stream", () => {
  it("replays the backlog with id/event/data frames, resumes from Last-Event-ID, and sends heartbeats", async () => {
    const { base, bus } = await harness();
    Effect.runSync(bus.shape.publish(makeEvent(5)));
    Effect.runSync(bus.shape.publish(makeEvent(6, { type: "mark.created", cardId: null, markId: null })));

    const backlog = await readUntil(await call(base, "/v1/stream?since=0"), "id: 6");
    expect(backlog).toContain("retry: 3000\n");
    expect(backlog).toContain(`id: 5\nevent: card.written\ndata: ${JSON.stringify(makeEvent(5))}\n\n`);

    const resumed = await readUntil(
      await call(base, "/v1/stream?since=0", { headers: { "last-event-id": "5" } }),
      "id: 6",
    );
    expect(resumed).not.toContain("id: 5\n");
    expect(resumed).toContain("event: mark.created");

    expect(await readUntil(await call(base, "/v1/stream?since=6"), ": heartbeat")).toContain(": heartbeat\n\n");
  });

  it("tells proxies and browsers not to buffer or cache the stream", async () => {
    const { base } = await harness();
    const res = await call(base, "/v1/stream");
    const names = ["content-type", "cache-control", "connection", "x-accel-buffering"];
    expect(names.map((name) => res.headers.get(name))).toEqual([
      "text/event-stream; charset=utf-8",
      "no-cache, no-transform",
      "keep-alive",
      "no",
    ]);
    await res.body?.cancel();
  });

  it("resumes from Last-Event-ID when ?since= is not a number", async () => {
    const { base, bus } = await harness();
    Effect.runSync(bus.shape.publish(makeEvent(5)));
    Effect.runSync(bus.shape.publish(makeEvent(6)));
    const res = await call(base, "/v1/stream?since=abc", { headers: { "last-event-id": "5" } });
    expect(await readUntil(res, "id: 6")).not.toContain("id: 5\n");
  });

  it("ends the response, frees its slot and stops its heartbeat when the event feed ends", async () => {
    const { workspace, auth } = await harness();
    const finite = createDeskHttpServer({
      workspace: {
        ...workspace,
        main: {
          ...workspace.main,
          subscribeEvents: () => ({
            async *[Symbol.asyncIterator]() {
              yield makeEvent(1);
            },
          }),
        },
      },
      auth,
      tailnetOnly: true,
      sandboxOrigin: SANDBOX_ORIGIN,
      heartbeatMs: 54_321,
    });
    listening.push(finite.server);
    await new Promise<void>((done) => finite.server.listen(0, "127.0.0.1", done));
    const started = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");
    try {
      const { port } = finite.server.address() as AddressInfo;
      expect(await (await call(`http://127.0.0.1:${port}`, "/v1/stream")).text()).toContain("id: 1\n");
      expect(finite.getHeldConnections()).toBe(0);
      const heartbeat = started.mock.results.find((_result, i) => started.mock.calls[i]?.[1] === 54_321);
      expect(heartbeat).toBeDefined();
      expect(cleared).toHaveBeenCalledWith(heartbeat?.value);
    } finally {
      started.mockRestore();
      cleared.mockRestore();
    }
  });

  it("streams live events published after subscribing", async () => {
    const { base, bus } = await harness();
    const res = await call(base, "/v1/stream?since=0");
    const pending = readUntil(res, "id: 9");
    Effect.runSync(bus.shape.publish(makeEvent(9, { type: "card.placed" })));
    expect(await pending).toContain("id: 9\nevent: card.placed\n");
  });

  it("includes human writes on human SSE streams for multi-tab sync while skipping agent self-echoes", async () => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read", "write"]);
    await call(base, "/v1/palette", { method: "PUT", json: { palette: "light" } });
    await call(base, "/v1/cards/agent-doc", {
      method: "PUT",
      token,
      headers: { "If-None-Match": "*" },
      json: { kind: "md", title: "Agent Doc", content: "# hi", idempotencyKey: "k-agent-sse" },
    });

    const humanBacklog = await readUntil(await call(base, "/v1/stream?since=0"), "id: 2");
    expect(humanBacklog).toContain("event: palette.changed");
    expect(humanBacklog).toContain("event: card.written");

    const agentBacklog = await readUntil(await call(base, "/v1/stream?since=0", { token }), "event: palette.changed");
    expect(agentBacklog).toContain("event: palette.changed");
    expect(agentBacklog).not.toContain("event: card.written");
  });
});

describe("adapters/http/server Streamable HTTP MCP", () => {
  it("routes MCP tools and events to the HTTP board, preserving explicit targets", async () => {
    const { base } = await harness();
    const post = async (path: string, json: unknown) =>
      body(await call(base, path, { method: "POST", json, headers: { "X-Desk-Board": "side" } }));
    await call(base, "/v1/boards", { method: "POST", json: { name: "Side", projectId: "default" } });
    const tool = (name: string, args = {}) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    await post("/mcp", tool("send_test_card"));
    expect(await post("/mcp", tool("board_snapshot"))).toMatchObject({
      result: { structuredContent: { boardId: "side", cards: [{ id: "welcome" }] } },
    });
    const poll = { jsonrpc: "2.0", id: 2, method: "events/poll", params: { name: "draugh.card.written", cursor: "0" } };
    expect(await post("/mcp", poll)).toMatchObject({ result: { events: [{ data: { boardId: "side" } }] } });
    expect(await post("/mcp?board=main", poll)).toMatchObject({ result: { events: [] } });
    expect(await post("/mcp", { ...poll, params: { ...poll.params, arguments: { boardId: "main" } } })).toMatchObject({
      result: { events: [] },
    });
  });

  it("tells GET /mcp callers which method to use", async () => {
    const { base } = await harness();
    const res = await call(base, "/mcp");
    expect([res.status, res.headers.get("allow")]).toEqual([405, "POST"]);
    expect(await body(res)).toMatchObject({ error: { message: "Draugh MCP is stateless; use POST /mcp" } });
  });

  it("checks the stateless protocol's headers against the body and answers with its statuses", async () => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read"]);
    const ask = async (method: string, headers: Record<string, string>, stamped = true) => {
      const _meta = {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      };
      const name = method === "events/poll" ? { name: "draugh.review.submitted" } : {};
      const params = { ...name, ...(stamped ? { _meta } : {}) };
      const res = await call(base, "/mcp", {
        method: "POST",
        token,
        headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...headers },
        json: { jsonrpc: "2.0", id: 1, method, params },
      });
      const { error } = await bodyAs<RpcBody>(res);
      return error === undefined ? [res.status] : [res.status, error.code, error.message];
    };
    const named = { "mcp-name": "draugh.review.submitted" };
    const encoded = `=?base64?${Buffer.from("draugh.review.submitted").toString("base64")}?=`;
    const mismatch = (header: string) => [
      400,
      -32020,
      `Header mismatch: ${header} is missing or differs from the body`,
    ];
    expect(await ask("events/poll", named)).toEqual([200]);
    expect(await ask("events/poll", { "mcp-name": encoded })).toEqual([200]);
    expect(await ask("events/list", {})).toEqual([200]);
    for (const wrong of [{}, { "mcp-name": `x${encoded}` }, { "mcp-name": `${encoded}x` }])
      expect(await ask("events/poll", wrong)).toEqual(mismatch("mcp-name"));
    expect(await ask("events/poll", { ...named, "mcp-method": "tools/list" })).toEqual(mismatch("mcp-method"));
    expect(await ask("events/list", { "mcp-protocol-version": "2025-06-18" })).toEqual(
      mismatch("mcp-protocol-version"),
    );
    expect(await ask("events/list", {}, false)).toEqual([
      400,
      -32602,
      "params._meta needs io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities",
    ]);
    expect(await ask("ping", {})).toEqual([404, -32601, "Method not found: ping"]);
  });

  it("serves JSON-RPC over POST /mcp for enrolled agents", async () => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read"]);
    const init = await call(base, "/mcp", {
      method: "POST",
      token,
      json: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    });
    expect(await body(init)).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18" } });
    const notified = await call(base, "/mcp", {
      method: "POST",
      token,
      json: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    expect(notified.status).toBe(202);
    const listed = await bodyAs<RpcBody>(
      await call(base, "/mcp", { method: "POST", token, json: { jsonrpc: "2.0", id: 2, method: "tools/list" } }),
    );
    expect(listed.result.tools).toHaveLength(TOOL_LIST.length);
    const write = await bodyAs<RpcBody>(
      await call(base, "/mcp", {
        method: "POST",
        token,
        json: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "send_test_card", arguments: {} } },
      }),
    );
    expect(write.result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("'write' scope") }],
    });
    const parse = await call(base, "/mcp", { method: "POST", token, body: "{nope" });
    expect(await body(parse)).toMatchObject({ error: { code: -32700 } });
    const noStream = await call(base, "/mcp");
    expect(noStream.status).toBe(405);
    expect(await body(noStream)).toEqual({
      error: { code: "bad_request", message: "Draugh MCP is stateless; use POST /mcp" },
    });
  });
});

describe("adapters/http/server MCP parity tools", () => {
  const toolCall = async (base: string, token: string, name: string, args: unknown) =>
    bodyAs<RpcBody>(
      await call(base, "/mcp", {
        method: "POST",
        token,
        json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      }),
    );

  it("keeps HTTP's human-only and webhook destination rules over POST /mcp", async () => {
    const { base, auth } = await harness({ cards: [makeCard("a")] });
    const token = await serviceGrant(auth, ["read", "write", "webhooks"]);
    expect((await toolCall(base, token, "delete_card", { id: "a" })).result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/^forbidden: Only humans may delete cards/) }],
    });
    expect((await call(base, "/v1/cards/a", { method: "DELETE", token })).status).toBe(403);
    const outside = { url: "https://example.com/hook", events: ["mark.created"] };
    expect((await toolCall(base, token, "register_webhook", outside)).result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/^bad_request: webhook destinations must be /) }],
    });
    const tailnet = { url: "http://100.64.0.9:9000/hook", events: ["mark.created"] };
    const created = await toolCall(base, token, "register_webhook", tailnet);
    const { id } = (created.result as { readonly structuredContent: { readonly id: string } }).structuredContent;
    expect(await body(await call(base, `/v1/webhooks/${id}`, { method: "DELETE", token }))).toEqual({ deleted: true });
    expect((await toolCall(base, token, "delete_webhook", { id })).result).toMatchObject({ isError: true });
  });
});

describe("adapters/http/server assets and static UI", () => {
  const assetsDir = mkdtempSync(join(tmpdir(), "desk-assets-"));
  writeFileSync(join(assetsDir, "shot.png"), "png-bytes");
  writeFileSync(join(assetsDir, "clip.mp4"), "0123456789");
  writeFileSync(join(assetsDir, "empty.mp4"), "");
  writeFileSync(join(assetsDir, "diagram.svg"), "<svg onload=alert(1)>");
  writeFileSync(join(assetsDir, "page.html"), "<script>alert(1)</script>");
  const webDistDir = mkdtempSync(join(tmpdir(), "desk-web-"));
  mkdirSync(join(webDistDir, "assets"));
  writeFileSync(join(webDistDir, "index.html"), "<!doctype html><title>Draugh</title>");
  writeFileSync(join(webDistDir, "assets", "app.js"), "console.log(1)");

  it("serves raster and video assets inline with Accept-Ranges and forces everything else to attachment + nosniff", async () => {
    const { base } = await harness({ assetsDir });
    const png = await call(base, "/a/shot.png");
    expect(png.headers.get("content-disposition")).toBe("inline");
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("accept-ranges")).toBe("bytes");
    const mp4 = await call(base, "/a/clip.mp4");
    expect(mp4.headers.get("content-disposition")).toBe("inline");
    expect(mp4.headers.get("content-type")).toBe("video/mp4");
    expect(mp4.headers.get("accept-ranges")).toBe("bytes");
    expect(await mp4.text()).toBe("0123456789");
    const svg = await call(base, "/a/diagram.svg");
    expect(svg.headers.get("content-disposition")).toBe('attachment; filename="diagram.svg"');
    expect(svg.headers.get("x-content-type-options")).toBe("nosniff");
    expect(svg.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect((await call(base, "/a/page.html")).headers.get("content-disposition")).toMatch(/^attachment/);
    expect((await call(base, "/a/..%2Fsecret")).status).toBe(404);
    expect((await call(base, "/a/missing.png")).status).toBe(404);
  });

  it("supports HTTP Range scrubbing (206 Partial Content and 416 Range Not Satisfiable) on /a/:id", async () => {
    const { base } = await harness({ assetsDir });
    const first = await call(base, "/a/clip.mp4", { headers: { range: "bytes=0-3" } });
    expect(first.status).toBe(206);
    expect(first.headers.get("content-type")).toBe("video/mp4");
    expect(first.headers.get("accept-ranges")).toBe("bytes");
    expect(first.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(first.headers.get("content-disposition")).toBe("inline");
    expect(await first.text()).toBe("0123");

    const single = await call(base, "/a/clip.mp4", { headers: { range: "bytes=3-3" } });
    expect(single.status).toBe(206);
    expect(single.headers.get("content-range")).toBe("bytes 3-3/10");
    expect(await single.text()).toBe("3");

    const open = await call(base, "/a/clip.mp4", { headers: { range: "bytes=6-" } });
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 6-9/10");
    expect(await open.text()).toBe("6789");

    const clamped = await call(base, "/a/clip.mp4", { headers: { range: "bytes=7-999" } });
    expect(clamped.status).toBe(206);
    expect(clamped.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(await clamped.text()).toBe("789");

    const suffix = await call(base, "/a/clip.mp4", { headers: { range: "bytes=-3" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(await suffix.text()).toBe("789");

    const hugeSuffix = await call(base, "/a/clip.mp4", { headers: { range: "bytes=-999" } });
    expect(hugeSuffix.status).toBe(206);
    expect(hugeSuffix.headers.get("content-range")).toBe("bytes 0-9/10");
    expect(await hugeSuffix.text()).toBe("0123456789");

    for (const invalid of [
      "bytes=10-",
      "bytes=5-3",
      "bytes=-0",
      "bytes=-",
      "items=0-1",
      "bytes=0-1, 2-3",
      "xbytes=0-1",
    ]) {
      const bad = await call(base, "/a/clip.mp4", { headers: { range: invalid } });
      expect(bad.status).toBe(416);
      expect(bad.headers.get("content-range")).toBe("bytes */10");
      expect(bad.headers.get("accept-ranges")).toBe("bytes");
      expect(bad.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await bad.text()).toBe("");
    }
    for (const emptyRangeHeader of ["bytes=0-0", "bytes=-1"]) {
      const emptyRange = await call(base, "/a/empty.mp4", { headers: { range: emptyRangeHeader } });
      expect(emptyRange.status).toBe(416);
      expect(emptyRange.headers.get("content-range")).toBe("bytes */0");
    }
  });

  it("404s missing assets and names that could escape the assets directory", async () => {
    const { base } = await harness();
    expect((await call(base, "/a/shot.png")).status).toBe(404);
    const escape = await call(base, "/a/..%2Fsecret.png");
    expect(escape.status).toBe(404);
    expect(await bodyAs<ErrorBody>(escape)).toEqual({
      error: { code: "not_found", message: "asset ../secret.png not found" },
    });
  });

  it("stores uploaded raster images at content-addressed ids, dedupes identical bytes, and serves them back", async () => {
    const uploads = mkdtempSync(join(tmpdir(), "desk-uploads-"));
    const { base } = await harness({ assetsDir: join(uploads, "nested") });
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const sha256 = createHash("sha256").update(png).digest("hex");
    const res = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "Image/PNG; charset=binary" },
      body: png,
    });
    expect(res.status).toBe(201);
    const out = await bodyAs<{ url: string }>(res);
    expect(out).toEqual({
      id: sha256.slice(0, 32),
      url: `/a/${sha256.slice(0, 32)}.png`,
      contentType: "image/png",
      bytes: 11,
      sha256,
    });
    const again = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: png,
    });
    expect(await body(again)).toEqual(out);
    expect(readdirSync(join(uploads, "nested"))).toEqual([`${sha256.slice(0, 32)}.png`]);
    const served = await call(base, out.url);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png);
    const jpeg = await bodyAs<{ url: string }>(
      await call(base, "/v1/assets", { method: "POST", headers: { "content-type": "image/jpeg" }, body: "jpg" }),
    );
    expect(jpeg.url).toMatch(/\.jpeg$/);
  });

  it("accepts a base64 JSON envelope and keeps a JSON body without one as a raw JSON asset", async () => {
    const { base } = await harness();
    const svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
    const envelope = await call(base, "/v1/assets", {
      method: "POST",
      json: { dataBase64: Buffer.from(svg).toString("base64"), filename: "Chart.SVG" },
    });
    expect(envelope.status).toBe(201);
    const out = await bodyAs<{ url: string; contentType: string; bytes: number }>(envelope);
    expect(out).toMatchObject({ url: expect.stringMatching(/^\/a\/[0-9a-f]{32}\.svg$/), contentType: "image/svg+xml" });
    expect(out.bytes).toBe(svg.length);
    const served = await call(base, out.url);
    expect(served.headers.get("content-type")).toBe("image/svg+xml");
    expect(served.headers.get("content-disposition")).toMatch(/^attachment; filename="[0-9a-f]{32}\.svg"$/);
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(await served.text()).toBe(svg);

    const typed = await bodyAs<{ contentType: string }>(
      await call(base, "/v1/assets", {
        method: "POST",
        json: { contentType: "text/csv", dataBase64: Buffer.from("a,b\n1,2\n").toString("base64"), filename: "x.png" },
      }),
    );
    expect(typed.contentType).toBe("text/csv");

    const raw = await call(base, "/v1/assets", { method: "POST", json: { rows: [1, 2] } });
    expect(raw.status).toBe(201);
    const rawOut = await bodyAs<{ url: string; contentType: string }>(raw);
    expect(rawOut.contentType).toBe("application/json");
    const rawServed = await call(base, rawOut.url);
    expect(rawServed.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await rawServed.text()).toBe('{"rows":[1,2]}');

    const bad = await call(base, "/v1/assets", {
      method: "POST",
      json: { contentType: "image/png", dataBase64: "@@" },
    });
    expect(bad.status).toBe(400);
    expect(await bodyAs<ErrorBody>(bad)).toEqual({
      error: {
        code: "bad_request",
        message: "dataBase64 is not valid base64",
        issues: [{ path: "dataBase64", message: "expected base64" }],
      },
    });
    const untyped = await call(base, "/v1/assets", { method: "POST", json: { dataBase64: "aGk=" } });
    expect(await bodyAs<ErrorBody>(untyped)).toMatchObject({
      error: { issues: [{ path: "contentType", message: "unsupported asset type ''" }] },
    });
  });

  it("serves CSV, JSONL, and NDJSON uploads as sandboxed attachments", async () => {
    const { base } = await harness();
    for (const [contentType, ext, served] of [
      ["text/csv", "csv", "text/csv; charset=utf-8"],
      ["application/x-ndjson", "ndjson", "application/x-ndjson"],
      ["application/jsonl", "jsonl", "application/x-ndjson; charset=utf-8"],
    ] as const) {
      const out = await bodyAs<{ url: string }>(
        await call(base, "/v1/assets", { method: "POST", headers: { "content-type": contentType }, body: "{}\n" }),
      );
      expect(out.url.endsWith(`.${ext}`)).toBe(true);
      const res = await call(base, out.url);
      expect(res.headers.get("content-type")).toBe(served);
      expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    }
  });

  it("stores uploaded MP4, WebM, and MOV videos and serves them inline up to the video ceiling", async () => {
    const uploads = mkdtempSync(join(tmpdir(), "desk-video-uploads-"));
    const { base } = await harness({ assetsDir: uploads });
    for (const [mimeType, ext, payload] of [
      ["video/mp4", "mp4", "ftypmp42"],
      ["video/webm", "webm", "webm-bytes"],
      ["video/quicktime", "mov", "ftypqt"],
    ] as const) {
      const res = await call(base, "/v1/assets", {
        method: "POST",
        headers: { "content-type": `${mimeType}; codecs=avc1` },
        body: payload,
      });
      expect(res.status).toBe(201);
      const out = await bodyAs<{ id: string; url: string }>(res);
      expect(out).toMatchObject({ url: `/a/${out.id}.${ext}`, contentType: mimeType, bytes: payload.length });
      const served = await call(base, out.url);
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe(mimeType);
      expect(served.headers.get("content-disposition")).toBe("inline");
      expect(served.headers.get("accept-ranges")).toBe("bytes");
      expect(await served.text()).toBe(payload);
    }

    const largeVideo = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "video/mp4" },
      body: new Uint8Array(MAX_BODY_BYTES + 1),
    });
    expect(largeVideo.status).toBe(201);

    const tooLargeVideo = await new Promise<{ status: number; body: string }>((done, fail) => {
      const req = httpRequest(
        `${base}/v1/assets`,
        {
          method: "POST",
          headers: { "content-type": "video/mp4", "content-length": String(MAX_VIDEO_ASSET_BYTES + 1) },
        },
        (res) => {
          const chunks: Array<Buffer> = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        },
      );
      req.on("error", fail);
      req.end();
    });
    expect(tooLargeVideo.status).toBe(413);
    expect(JSON.parse(tooLargeVideo.body)).toMatchObject({
      error: { code: "payload_too_large", message: `request body exceeds ${MAX_VIDEO_ASSET_BYTES} bytes` },
    });
  });

  it("rejects unsupported, empty, and oversized uploads", async () => {
    const { base } = await harness();
    const html = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "text/html" },
      body: "<p>",
    });
    expect(html.status).toBe(400);
    expect(await bodyAs<ErrorBody>(html)).toEqual({
      error: {
        code: "bad_request",
        message: SUPPORTED_ASSET_TYPES_MESSAGE,
        issues: [{ path: "contentType", message: "unsupported asset type 'text/html'" }],
      },
    });
    const bare = await call(base, "/v1/assets", { method: "POST", body: Uint8Array.from([1]) });
    expect(await bodyAs<ErrorBody>(bare)).toMatchObject({
      error: { issues: [{ message: "unsupported asset type ''" }] },
    });
    const empty = await call(base, "/v1/assets", { method: "POST", headers: { "content-type": "image/png" } });
    expect(await bodyAs<ErrorBody>(empty)).toMatchObject({
      error: { code: "bad_request", message: "asset upload is empty" },
    });
    const exactLimit = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array(MAX_BODY_BYTES),
    });
    expect(exactLimit.status).toBe(201);
    const huge = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array(MAX_BODY_BYTES + 1),
    });
    expect(huge.status).toBe(413);
    const hugeEnvelope = await call(base, "/v1/assets", {
      method: "POST",
      json: { contentType: "image/png", dataBase64: Buffer.alloc(MAX_BODY_BYTES + 3).toString("base64") },
    });
    expect(await bodyAs<ErrorBody>(hugeEnvelope)).toEqual({
      error: { code: "payload_too_large", message: `asset exceeds ${MAX_BODY_BYTES} bytes` },
    });
  });

  it("evicts unreferenced assets, least recently served first, to stay within the workspace budget", async () => {
    const { base } = await harness({ assetBudgetBytes: 10 });
    const upload = async (text: string) =>
      bodyAs<{ url: string }>(
        await call(base, "/v1/assets", { method: "POST", headers: { "content-type": "text/plain" }, body: text }),
      );
    const first = await upload("aaaa");
    const second = await upload("bbbb");
    expect((await call(base, first.url)).status).toBe(200);
    const third = await upload("cccc");
    expect((await call(base, second.url)).status).toBe(404);
    expect((await call(base, first.url)).status).toBe(200);
    expect((await call(base, third.url)).status).toBe(200);
    const tooBig = await call(base, "/v1/assets", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x".repeat(11),
    });
    expect(tooBig.status).toBe(413);
  });

  it("serves the built web UI without escaping its directory", async () => {
    const { base, desk } = await harness({ webDistDir });
    const index = await call(base, "/");
    expect(index.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const frameHeaders = (res: Response): ReadonlyArray<string | null> => [
      res.headers.get("content-security-policy"),
      res.headers.get("x-frame-options"),
    ];
    expect(frameHeaders(index)).toEqual(["frame-ancestors 'self'", "SAMEORIGIN"]);
    expect(await index.text()).toContain("<title>Draugh</title>");
    const etag = index.headers.get("etag");
    expect(etag).toMatch(/^W\/"/);
    const cached = await call(base, "/", { headers: { "if-none-match": etag ?? "" } });
    expect(cached.status).toBe(304);
    expect(cached.headers.get("etag")).toBe(etag);
    expect(frameHeaders(cached)).toEqual(["frame-ancestors 'self'", "SAMEORIGIN"]);
    expect(await (await call(base, "/assets/app.js")).text()).toBe("console.log(1)");
    expect((await call(base, "/assets/missing.js")).status).toBe(404);
    expect((await call(base, "/", { method: "POST" })).status).toBe(404);
    expect(await rawFrom(desk.server, "127.0.0.1", "/assets/..%2F..%2Fetc%2Fpasswd")).toMatch(/^HTTP\/1\.1 404 /);
    expect(await rawFrom(desk.server, "127.0.0.1", "/../etc/passwd")).toMatch(/^HTTP\/1\.1 404 /);
  });

  it.each([
    ["png", "image/png"],
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["gif", "image/gif"],
    ["webp", "image/webp"],
    ["avif", "image/avif"],
    ["svg", "image/svg+xml"],
    ["ico", "image/x-icon"],
    ["html", "text/html; charset=utf-8"],
    ["css", "text/css; charset=utf-8"],
    ["js", "text/javascript; charset=utf-8"],
    ["json", "application/json; charset=utf-8"],
    ["jsonl", "application/x-ndjson; charset=utf-8"],
    ["map", "application/json; charset=utf-8"],
    ["txt", "text/plain; charset=utf-8"],
    ["csv", "text/csv; charset=utf-8"],
    ["ndjson", "application/x-ndjson"],
    ["woff2", "font/woff2"],
    ["mp4", "video/mp4"],
    ["webm", "video/webm"],
    ["mov", "video/quicktime"],
    ["pdf", "application/pdf"],
    ["PDF", "application/pdf"],
    ["bin", "application/octet-stream"],
  ])("serves .%s files as %s", async (ext, mime) => {
    const dir = mkdtempSync(join(tmpdir(), "desk-web-mime-"));
    writeFileSync(join(dir, `file.${ext}`), "x");
    const { base } = await harness({ webDistDir: dir });
    expect((await call(base, `/file.${ext}`)).headers.get("content-type")).toBe(mime);
  });

  it("never serves paths outside the web directory, devices or unreadable files", async () => {
    const parent = mkdtempSync(join(tmpdir(), "desk-web-escape-"));
    const dir = join(parent, "web");
    for (const name of [dir, `${dir}-secret`]) mkdirSync(name);
    for (const path of ["secret.txt", "web-secret/key.txt", "web/open.txt", "web/locked.txt"])
      writeFileSync(join(parent, path), "contents");
    symlinkSync("/dev/null", join(dir, "device.txt"));
    chmodSync(join(dir, "locked.txt"), 0);
    const { desk } = await harness({ webDistDir: dir });
    const status = async (path: string) => (await rawGet(desk.server, path, ["Host: desk"])).slice(9, 12);
    expect(await status("/open.txt")).toBe("200");
    for (const path of ["/../secret.txt", "/../web-secret/key.txt", "/device.txt", "/locked.txt"])
      expect(await status(path), path).toBe("404");
  });

  it("reloads a page when its size or modification time changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-web-reload-"));
    const { base } = await harness({ webDistDir: dir });
    const served = async (text: string, mtime: number) => {
      writeFileSync(join(dir, "page.txt"), text);
      utimesSync(join(dir, "page.txt"), mtime, mtime);
      return (await call(base, "/page.txt")).text();
    };
    expect(await served("one", 1_000)).toBe("one");
    expect(await served("two", 2_000)).toBe("two");
    expect(await served("three", 2_000)).toBe("three");
    expect(await served("THREE", 2_000)).toBe("three");
  });

  it("keeps the 64 most recently loaded files in memory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-web-cache-"));
    const assets = join(dir, "assets");
    mkdirSync(assets);
    const paths = Array.from({ length: 65 }, (_, i) => `/assets/${i}.txt`);
    for (const path of paths) writeFileSync(join(dir, path), path);
    const { base } = await harness({ webDistDir: dir });
    const statusOf = async (path: string) => (await call(base, path)).status;
    for (const path of paths.slice(0, 64)) expect(await statusOf(path)).toBe(200);
    for (const path of paths.slice(0, 64)) rmSync(join(dir, path));
    for (const path of paths) expect(await statusOf(path), path).toBe(200);
    expect(await statusOf("/assets/0.txt")).toBe(404);
    expect(await statusOf("/assets/1.txt")).toBe(200);
  });

  it("serves brotli/gzip static assets with Vary: Accept-Encoding and skips binary files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-web-compress-"));
    mkdirSync(join(dir, "assets"));
    const js = "export const hello = 'draugh';\n".repeat(40);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    writeFileSync(join(dir, "index.html"), '<head><script src="/assets/bundle-12345678.js"></script></head>');
    writeFileSync(join(dir, "assets", "bundle-12345678.js"), js);
    writeFileSync(join(dir, "assets", "logo.png"), png);
    const { base } = await harness({ webDistDir: dir, basePath: "/u/tri" });
    const rawGet = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>(
        (done, fail) => {
          const req = httpRequest(`${base}${path}`, { method: "GET", headers }, (res) => {
            const chunks: Array<Buffer> = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () =>
              done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
            );
          });
          req.on("error", fail);
          req.end();
        },
      );
    const br = await rawGet("/u/tri/assets/bundle-12345678.js", { "accept-encoding": "gzip, br" });
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers["vary"]).toBe("Accept-Encoding");
    expect(br.body.byteLength).toBeLessThan(Buffer.byteLength(js));
    expect(brotliDecompressSync(br.body).toString("utf8")).toBe(js);
    const brAgain = await rawGet("/u/tri/assets/bundle-12345678.js", { "accept-encoding": "br" });
    expect(brAgain.body.equals(br.body)).toBe(true);
    const gz = await rawGet("/u/tri/assets/bundle-12345678.js", { "accept-encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers["vary"]).toBe("Accept-Encoding");
    expect(gz.body.byteLength).toBeLessThan(Buffer.byteLength(js));
    expect(gunzipSync(gz.body).toString("utf8")).toBe(js);
    const plain = await rawGet("/u/tri/assets/bundle-12345678.js", { "accept-encoding": "identity" });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["vary"]).toBe("Accept-Encoding");
    expect(plain.body.toString("utf8")).toBe(js);
    const notMod = await rawGet("/u/tri/assets/bundle-12345678.js", {
      "accept-encoding": "br",
      "if-none-match": String(br.headers["etag"]),
    });
    expect(notMod.status).toBe(304);
    expect(notMod.headers["content-encoding"]).toBeUndefined();
    expect(notMod.headers["vary"]).toBe("Accept-Encoding");
    const indexBr = await rawGet("/u/tri/", { "accept-encoding": "br" });
    expect(indexBr.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(indexBr.body).toString("utf8")).toContain('window.__DRAUGH_BASE_PATH__="/u/tri";');
    const img = await rawGet("/u/tri/assets/logo.png", { "accept-encoding": "br, gzip" });
    expect(img.headers["content-encoding"]).toBeUndefined();
    expect(img.headers["vary"]).toBeUndefined();
    expect(img.body.equals(png)).toBe(true);
  });
});

describe("adapters/http/server workspace and boards", () => {
  const createRetryFlow = async (base: string): Promise<void> => {
    expect((await call(base, "/v1/projects", { method: "POST", json: { name: "Auth" } })).status).toBe(201);
    const created = await call(base, "/v1/boards", { method: "POST", json: { projectId: "auth", name: "Retry flow" } });
    expect(created.status).toBe(201);
    expect(await body(created)).toMatchObject({ id: "retry-flow", projectId: "auth", cardCount: 0, settled: false });
  };

  const putMd = (base: string, path: string, headers: Record<string, string> = {}) =>
    call(base, path, {
      method: "PUT",
      headers: { "if-none-match": "*", "idempotency-key": `k-${path}`, ...headers },
      json: { kind: "md", content: "# hi" },
    });

  it("escapes the render token after a non-default Board query", async () => {
    const { base } = await harness({ signRenderToken: () => "a&b+c" });
    await createRetryFlow(base);
    expect((await putMd(base, "/v1/cards/plan?board=retry-flow")).status).toBe(200);
    expect(await body(await call(base, "/v1/board?board=retry-flow&since=0"))).toMatchObject({
      cards: [{ url: `${SANDBOX_ORIGIN}/s/plan?board=retry-flow&rt=a%26b%2Bc` }],
    });
  });

  it("lists, creates, renames, settles, and deletes projects and boards", async () => {
    const { base } = await harness();
    await createRetryFlow(base);
    const renamed = await call(base, "/v1/projects/auth", { method: "PATCH", json: { name: "Auth v2" } });
    expect(await body(renamed)).toMatchObject({ id: "auth", name: "Auth v2" });
    const settled = await call(base, "/v1/boards/retry-flow", { method: "PATCH", json: { settled: true } });
    expect(await body(settled)).toMatchObject({ id: "retry-flow", settled: true });
    expect(await body(await call(base, "/v1/workspace"))).toMatchObject({
      projects: [{ id: "default" }, { id: "auth", name: "Auth v2" }],
      boards: [{ id: "main" }, { id: "retry-flow", settled: true, cardCount: 0, openMarks: 0 }],
    });
    expect(await body(await call(base, "/v1/boards/retry-flow", { method: "DELETE" }))).toEqual({ deleted: true });
    expect(await body(await call(base, "/v1/projects/auth", { method: "DELETE" }))).toEqual({ deleted: true });
    expect((await call(base, "/v1/boards/main", { method: "DELETE" })).status).toBe(400);
    expect((await call(base, "/v1/projects/default", { method: "DELETE" })).status).toBe(400);
  });

  it("404s unknown or malformed project and board ids and 400s invalid bodies", async () => {
    const { base } = await harness();
    for (const [method, path] of [
      ["PATCH", "/v1/projects/nope"],
      ["DELETE", "/v1/boards/Bad%20Id"],
      ["PATCH", "/v1/boards/nope"],
    ] as const) {
      expect((await call(base, path, { method, json: { name: "X" } })).status).toBe(404);
    }
    expect((await call(base, "/v1/projects", { method: "POST", json: { name: " padded" } })).status).toBe(400);
    expect((await call(base, "/v1/boards", { method: "POST", json: { name: "X" } })).status).toBe(400);
  });

  it.each([
    ["GET", "/v1/board?board=nope!", undefined, "board nope! not found"],
    ["PATCH", "/v1/projects/Bad%20Id", { name: "X" }, "project Bad Id not found"],
    ["PATCH", "/v1/boards/Bad%20Id", { name: "X" }, "board Bad Id not found"],
    ["GET", "/v1/cards/ghost", undefined, "card ghost not found"],
    ["GET", "/v1/cards/ghost?png=1", undefined, "card ghost has no PNG"],
    ["GET", "/v1/cards/ghost/history", undefined, "card ghost not found"],
    ["GET", "/v1/cards/ghost/history?format=ndjson", undefined, "card ghost not found"],
    ["PATCH", "/v1/cards/ghost/frame", { x: 1 }, "card ghost not found"],
    ["GET", "/p/ghost", undefined, "card ghost not found"],
    ["GET", "/v1/marks/m9/crop.png", undefined, "mark m9 not found"],
    ["PATCH", "/v1/marks/m9", { text: "x" }, "mark m9 not found"],
    ["POST", "/v1/marks/m9/reply", { status: "seen" }, "mark m9 not found"],
    ["POST", "/v1/marks/m9/resolve", undefined, "mark m9 not found"],
    ["DELETE", "/v1/webhooks/w9", undefined, "webhook w9 not found"],
    ["GET", "/a/gone.png", undefined, "asset gone.png not found"],
  ])("%s %s names what it couldn't find", async (method, path, json, message) => {
    const { base } = await harness();
    const res = await call(base, path, { method, json });
    expect(res.status).toBe(404);
    expect((await bodyAs<ErrorBody>(res)).error.message).toBe(message);
  });

  it("names the board query it couldn't read", async () => {
    const { base } = await harness();
    const res = await call(base, "/v1/board?since=abc");
    expect(res.status).toBe(400);
    expect((await bodyAs<ErrorBody>(res)).error.message).toBe("board query failed validation");
  });

  it("caches read-only Board bodies per board", async () => {
    const { base, workspace } = await harness({ humans: new Map(), publicRead: "board" });
    await workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "Side" }, humanCaller);
    const cache = async (path: string) => (await call(base, path)).headers.get("x-desk-cache");
    expect(await cache("/v1/board")).toBe("miss");
    expect(await cache("/v1/board?board=side")).toBe("miss");
    expect(await cache("/v1/board")).toBe("hit");
  });

  it("scopes board routes with ?board= or X-Desk-Board, defaulting to main", async () => {
    const { base } = await harness();
    await createRetryFlow(base);
    expect((await putMd(base, "/v1/cards/plan?board=retry-flow")).status).toBe(200);
    expect((await putMd(base, "/v1/cards/spec", { "x-desk-board": "retry-flow" })).status).toBe(200);
    expect((await putMd(base, "/v1/cards/home")).status).toBe(200);
    const sub = await bodyAs<{ cards: ReadonlyArray<{ id: string; url: string; apiUrl: string }> }>(
      await call(base, "/v1/board?board=retry-flow"),
    );
    expect(sub.cards.map((c) => c.id).toSorted()).toEqual(["plan", "spec"]);
    expect(sub.cards.find((c) => c.id === "plan")?.url).toBe(`${SANDBOX_ORIGIN}/s/plan?board=retry-flow`);
    const main = await bodyAs<{ cards: ReadonlyArray<{ id: string; url: string }> }>(await call(base, "/v1/board"));
    expect(main.cards.map((c) => [c.id, c.url])).toEqual([["home", `${SANDBOX_ORIGIN}/s/home`]]);
    const since = await bodyAs<BoardBody>(await call(base, "/v1/board?board=retry-flow&since=0"));
    expect(since.cards).toHaveLength(2);
    expect((await call(base, "/v1/cards/plan?board=retry-flow")).status).toBe(200);
    await call(base, "/v1/cards/sketch?board=retry-flow", {
      method: "PUT",
      headers: { "if-none-match": "*", "idempotency-key": "k-sketch" },
      json: { kind: "html", title: "Sketch", content: "<p>draft</p>" },
    });
    expect(await (await call(base, "/v1/cards/sketch/markdown?board=retry-flow")).text()).toBe(
      `## Sketch\n\n[Open live card](${SANDBOX_ORIGIN}/s/sketch?board=retry-flow)\n\n> draft\n`,
    );
    expect((await call(base, "/v1/cards/plan")).status).toBe(404);
    expect((await call(base, "/v1/board?board=nope")).status).toBe(404);
    expect((await call(base, "/v1/board", { headers: { "x-desk-board": "Bad Id" } })).status).toBe(404);
    const feed = await bodyAs<{ items: ReadonlyArray<{ boardId: string; cardId: string; kind: string }> }>(
      await call(base, "/v1/feed"),
    );
    expect(feed.items.map((item) => `${item.boardId}/${item.cardId}`).toSorted()).toEqual([
      "main/home",
      "retry-flow/plan",
      "retry-flow/sketch",
      "retry-flow/spec",
    ]);
    expect((await bodyAs<{ items: ReadonlyArray<unknown> }>(await call(base, "/v1/feed?limit=1"))).items).toHaveLength(
      1,
    );
    const badLimit = await call(base, "/v1/feed?limit=0");
    expect(badLimit.status).toBe(400);
    expect((await bodyAs<ErrorBody>(badLimit)).error.message).toBe("feed query failed validation");
    expect(await body(await call(base, "/v1/workspace"))).toMatchObject({
      boards: [
        { id: "main", cardCount: 1 },
        { id: "retry-flow", cardCount: 3 },
      ],
    });
  });

  it("caches GET /v1/board per board with a strong ETag and answers 304 until the board changes", async () => {
    const { base } = await harness();
    await createRetryFlow(base);
    expect((await putMd(base, "/v1/cards/home")).status).toBe(200);
    expect((await putMd(base, "/v1/cards/plan?board=retry-flow")).status).toBe(200);
    const snap = async (path: string, headers: Record<string, string> = {}) => {
      const res = await call(base, path, { headers });
      return [res.status, res.headers.get("x-desk-cache"), res.headers.get("etag"), await res.text()] as const;
    };
    const [, mainCache, mainEtag, mainText] = await snap("/v1/board");
    const [, flowCache, flowEtag] = await snap("/v1/board?board=retry-flow");
    expect([mainCache, flowCache]).toEqual(["miss", "miss"]);
    expect(mainEtag).toMatch(/^"[\w-]{22}"$/);
    expect(flowEtag).not.toBe(mainEtag);
    expect(await snap("/v1/board")).toEqual([200, "hit", mainEtag, mainText]);
    expect((await snap("/v1/board?board=retry-flow"))[1]).toBe("hit");
    const notModified = await call(base, "/v1/board", { headers: { "if-none-match": String(mainEtag) } });
    expect([notModified.status, await notModified.text()]).toEqual([304, ""]);
    expect(notModified.headers.get("etag")).toBe(mainEtag);
    expect(notModified.headers.get("cache-control")).toBe("private, no-cache");
    expect((await call(base, "/v1/board")).headers.get("cache-control")).toBe("private, no-cache");
    expect((await putMd(base, "/v1/cards/next")).status).toBe(200);
    const [status, cache, etag] = await snap("/v1/board", { "if-none-match": String(mainEtag) });
    expect([status, cache]).toEqual([200, "miss"]);
    expect(etag).not.toBe(mainEtag);
    expect((await snap("/v1/board?board=retry-flow"))[1]).toBe("hit");
    const since = await call(base, "/v1/board?since=0", { headers: { "if-none-match": String(etag) } });
    expect([since.status, since.headers.get("etag"), since.headers.get("x-desk-cache")]).toEqual([200, null, null]);
  });

  it("reads and syncs the board trace per board, scoped to read and write", async () => {
    const { base, auth } = await harness();
    await createRetryFlow(base);
    const steps = [
      { kind: "prompt", title: "plan it" },
      { kind: "tool", title: "Bash ls", status: "ok" },
    ];
    const sync = (path: string, init: CallInit = {}) =>
      call(base, path, { method: "POST", json: { steps, source: "t1.jsonl" }, ...init });
    expect(await body(await sync("/v1/trace?board=retry-flow"))).toEqual({ added: 2, count: 2 });
    expect(await body(await sync("/v1/trace?board=retry-flow"))).toEqual({ added: 2, count: 2 });
    const stamped = steps.map((step) => ({ ...step, source: "t1.jsonl" }));
    expect(await body(await call(base, "/v1/trace?board=retry-flow"))).toEqual({ steps: stamped, count: 2 });
    expect(await body(await call(base, "/v1/trace?board=retry-flow&limit=1"))).toEqual({
      steps: stamped.slice(1),
      count: 2,
    });
    expect(await body(await call(base, "/v1/trace"))).toEqual({ steps: [], count: 0 });
    const badLimit = await call(base, "/v1/trace?limit=0");
    expect(badLimit.status).toBe(400);
    expect((await bodyAs<ErrorBody>(badLimit)).error.message).toBe("trace query failed validation");
    expect((await sync("/v1/trace", { json: { steps: [{ kind: "note", title: "x" }] } })).status).toBe(400);
    const reader = await enrollAgent(base, ["read"]);
    expect((await call(base, "/v1/trace", { token: reader })).status).toBe(200);
    expect((await sync("/v1/trace", { token: reader })).status).toBe(403);
    const writer = await serviceGrant(auth, ["write"], "writer");
    expect((await sync("/v1/trace", { token: writer, json: { steps } })).status).toBe(200);
    expect((await sync("/v1/trace", { token: writer })).status).toBe(403);
    const editor = await serviceGrant(auth, ["edit"], "editor");
    expect((await sync("/v1/trace", { token: editor })).status).toBe(200);
    expect((await call(base, "/v1/trace", { token: writer })).status).toBe(403);
  });

  it("lists board snapshots and restores one per board, human-only", async () => {
    const { base } = await harness();
    await createRetryFlow(base);
    expect((await putMd(base, "/v1/cards/plan?board=retry-flow")).status).toBe(200);
    expect((await putMd(base, "/v1/cards/spec", { "x-desk-board": "retry-flow" })).status).toBe(200);
    expect((await putMd(base, "/v1/cards/home")).status).toBe(200);
    interface History {
      readonly snapshots: ReadonlyArray<{ readonly sha: string; readonly isHead: boolean }>;
    }
    const history = await bodyAs<History>(await call(base, "/v1/board/history?board=retry-flow"));
    expect(history.snapshots.map((s) => s.isHead)).toEqual([true, false]);
    expect((await bodyAs<History>(await call(base, "/v1/board/history?limit=1"))).snapshots).toHaveLength(1);
    const badLimit = await call(base, "/v1/board/history?limit=0");
    expect(badLimit.status).toBe(400);
    expect((await bodyAs<ErrorBody>(badLimit)).error.message).toBe("board history query failed validation");
    const targetSha = history.snapshots[1]?.sha ?? "";
    const token = await enrollAgent(base, ["read", "write"]);
    const restore = (init: CallInit) => call(base, "/v1/board/restore?board=retry-flow", { method: "POST", ...init });
    expect((await restore({ token, json: { targetSha } })).status).toBe(403);
    expect((await call(base, "/v1/board/history?board=retry-flow", { token })).status).toBe(200);
    expect(await body(await restore({ json: { targetSha } }))).toEqual({
      sha: expect.any(String),
      seq: 3,
      restoredFrom: targetSha,
    });
    expect((await restore({ json: { targetSha: "abcdef1" } })).status).toBe(404);
    expect((await restore({ json: { targetSha: "HEAD" } })).status).toBe(400);
    expect((await call(base, "/v1/board/restore", { method: "POST", json: { targetSha } })).status).toBe(404);
  });

  it("caches GET /v1/board/history per (boardId, head, limit) and invalidates when head changes", async () => {
    const { base } = await harness();
    await createRetryFlow(base);
    const fetchHistory = async (path: string) => {
      const res = await call(base, path);
      return [res.status, res.headers.get("x-desk-cache"), await res.text()] as const;
    };
    const [, emptyFirst, emptyBody] = await fetchHistory("/v1/board/history");
    expect([emptyFirst, JSON.parse(emptyBody)]).toEqual(["miss", { snapshots: [] }]);
    expect(await fetchHistory("/v1/board/history")).toEqual([200, "hit", emptyBody]);
    expect((await putMd(base, "/v1/cards/home")).status).toBe(200);
    expect((await putMd(base, "/v1/cards/plan?board=retry-flow")).status).toBe(200);
    const [, mainMiss, mainBody] = await fetchHistory("/v1/board/history");
    expect(mainMiss).toBe("miss");
    expect(await fetchHistory("/v1/board/history")).toEqual([200, "hit", mainBody]);
    const [, limMiss, limBody] = await fetchHistory("/v1/board/history?limit=1");
    expect(limMiss).toBe("miss");
    expect(await fetchHistory("/v1/board/history?limit=1")).toEqual([200, "hit", limBody]);
    const [, flowMiss, flowBody] = await fetchHistory("/v1/board/history?board=retry-flow");
    expect(flowMiss).toBe("miss");
    expect(await fetchHistory("/v1/board/history?board=retry-flow")).toEqual([200, "hit", flowBody]);
    expect((await putMd(base, "/v1/cards/second")).status).toBe(200);
    const [, mainNext, mainNextBody] = await fetchHistory("/v1/board/history");
    expect(mainNext).toBe("miss");
    expect(JSON.parse(mainNextBody).snapshots).toHaveLength(2);
    const [, lim1Miss, lim1Body] = await fetchHistory("/v1/board/history?limit=1");
    const [, lim2Miss, lim2Body] = await fetchHistory("/v1/board/history?limit=2");
    expect([lim1Miss, lim2Miss]).toEqual(["miss", "miss"]);
    expect(JSON.parse(lim1Body).snapshots).toHaveLength(1);
    expect(JSON.parse(lim2Body).snapshots).toHaveLength(2);
    expect((await fetchHistory("/v1/board/history?board=retry-flow"))[1]).toBe("hit");
  });

  it("streams workspace.updated without an SSE id so it never moves Last-Event-ID", async () => {
    const { base, bus } = await harness();
    Effect.runSync(bus.shape.publish(makeEvent(1)));
    const res = await call(base, "/v1/stream?since=0");
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readTo = async (marker: string): Promise<void> => {
      while (!text.includes(marker)) {
        const chunk = await reader?.read();
        if (chunk === undefined || chunk.done) return;
        text += decoder.decode(chunk.value);
      }
    };
    await readTo("id: 1\n");
    await call(base, "/v1/projects", { method: "POST", json: { name: "Auth" } });
    await readTo("workspace.updated");
    await reader?.cancel();
    expect(text).toContain("\n\nevent: workspace.updated\ndata: ");
    expect(text).not.toContain("id: 0");
  });
});

const KEY_COOKIE_ATTRS = "Path=/; Max-Age=7776000; HttpOnly; SameSite=Lax";

describe("adapters/http/server publicRead", () => {
  const cards = [makeCard("plan", { title: "Plan" })];

  it("serves board, card, asset, permalink, and stream reads anonymously in board mode, read-only", async () => {
    const { base } = await harness({ humans: new Map(), cards, publicRead: "board" });
    const board = await bodyAs<BoardBody & { readonly readonly?: boolean }>(await call(base, "/v1/board"));
    expect(board.readonly).toBe(true);
    expect(board.cards).toHaveLength(1);
    expect((await call(base, "/v1/cards/plan")).status).toBe(200);
    expect((await call(base, "/p/plan")).status).toBe(200);
    expect((await call(base, "/a/missing.png")).status).toBe(404);
    expect(await readUntil(await call(base, "/v1/stream?since=0"), ": connected")).toContain("retry: 3000");
    expect((await call(base, "/v1/workspace")).status).toBe(401);
    expect((await call(base, "/v1/marks")).status).toBe(401);
    expect((await call(base, "/v1/test-card", { method: "POST" })).status).toBe(401);
    expect((await call(base, "/v1/viewport/focus", { method: "POST", json: { cardId: "plan" } })).status).toBe(401);
    expect((await call(base, "/v1/board/palette", { method: "PUT", json: { palette: "light" } })).status).toBe(401);
  });

  it("serves every read GET in full mode but keeps human-only and write routes closed", async () => {
    const { base } = await harness({ humans: new Map(), cards, publicRead: "full" });
    expect((await call(base, "/v1/workspace")).status).toBe(200);
    expect((await call(base, "/v1/marks")).status).toBe(200);
    expect((await call(base, "/auth/me")).status).toBe(401);
    expect((await call(base, "/auth/grants")).status).toBe(403);
    expect((await call(base, "/v1/test-card", { method: "POST" })).status).toBe(401);
    expect((await call(base, "/v1/cards/plan", { token: "forged" })).status).toBe(401);
  });

  it("flags read-only callers on GET /v1/board and leaves writers unflagged", async () => {
    const { base } = await harness({ cards });
    const reader = await enrollAgent(base, ["read"]);
    expect(await body(await call(base, "/v1/board?since=0", { token: reader }))).toMatchObject({ readonly: true });
    const readerRes = await call(base, "/v1/board", { token: reader });
    expect(await body(readerRes)).toMatchObject({ readonly: true });
    const writerRes = await call(base, "/v1/board");
    expect(await body(writerRes)).not.toHaveProperty("readonly");
    const readerEtag = String(readerRes.headers.get("etag"));
    expect(writerRes.headers.get("etag")).not.toBe(readerEtag);
    const readerAgain = await call(base, "/v1/board", { token: reader, headers: { "if-none-match": readerEtag } });
    expect([readerAgain.status, readerAgain.headers.get("x-desk-cache")]).toEqual([304, "hit"]);
    const writerWithReaderEtag = await call(base, "/v1/board", { headers: { "if-none-match": readerEtag } });
    expect([writerWithReaderEtag.status, writerWithReaderEtag.headers.get("x-desk-cache")]).toEqual([200, "hit"]);
  });
});

describe("adapters/http/server ?key= cookie sessions", () => {
  it("trades a valid ?key= token for an HttpOnly cookie and redirects without the key", async () => {
    const { base } = await harness();
    const token = await enrollAgent(base, ["read", "write"]);
    const res = await call(base, `/v1/board?x=1&key=${token}`, { redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/v1/board?x=1");
    expect(res.headers.get("set-cookie")).toBe(`draugh_key=${token}; ${KEY_COOKIE_ATTRS}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const secure = await call(base, `/?key=${token}`, {
      redirect: "manual",
      headers: { "x-forwarded-proto": "https" },
    });
    expect(secure.headers.get("location")).toBe("/");
    expect(secure.headers.get("set-cookie")).toBe(`draugh_key=${token}; ${KEY_COOKIE_ATTRS}`);

    const proxied = await harness({ trustProxy: true });
    const proxyToken = await enrollAgent(proxied.base, ["read"]);
    const proxiedSecure = await call(proxied.base, `/?key=${proxyToken}`, {
      redirect: "manual",
      headers: { "x-forwarded-proto": "https" },
    });
    expect(proxiedSecure.headers.get("location")).toBe("/");
    expect(proxiedSecure.headers.get("set-cookie")).toBe(`draugh_key=${proxyToken}; ${KEY_COOKIE_ATTRS}; Secure`);
  });

  it("prevents protocol-relative and backslash open redirects on ?key= bootstrap", async () => {
    const { base, desk } = await harness();
    const token = await enrollAgent(base, ["read"]);
    for (const attack of [`//evil.com?key=${token}`, `/\\evil.com?key=${token}`, `///evil.com/path?key=${token}`]) {
      const raw = await rawRequest(desk.server, "127.0.0.1", "GET", attack);
      expect(raw).toMatch(/^HTTP\/1\.1 303 /);
      expect(raw).toContain("Location: /\r\n");
      expect(raw).not.toContain("evil.com");
      expect(raw).toContain("X-Frame-Options: DENY\r\n");
      expect(raw).toContain("Referrer-Policy: no-referrer\r\n");
    }
  });

  it("rejects a bad ?key= and leaves non-GET requests to normal auth", async () => {
    const { base } = await harness({ humans: new Map() });
    const bad = await call(base, "/v1/board?key=forged", { redirect: "manual" });
    expect(bad.status).toBe(401);
    expect((await bodyAs<ErrorBody>(bad)).error.message).toBe("invalid or revoked ?key= token");
    const post = await call(base, "/v1/test-card?key=forged", { method: "POST" });
    expect(post.status).toBe(401);
    expect((await bodyAs<ErrorBody>(post)).error.message).toContain("missing bearer token");
    expect((await call(base, "/v1/board?x=1", { redirect: "manual" })).status).toBe(401);
    const crossSite = await call(base, "/v1/test-card", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(crossSite.status).toBe(401);
  });

  it("stops at the redirect instead of also authenticating and running the route", async () => {
    const consulted: Array<string | undefined> = [];
    const { base } = await harness({
      authenticate: async (req) => {
        consulted.push(req.url);
        return null;
      },
    });
    const token = await enrollAgent(base, ["read"]);
    consulted.length = 0;
    expect((await call(base, `/v1/board?key=${token}`, { redirect: "manual" })).status).toBe(303);
    expect(consulted).toEqual([]);
  });

  it("prefers a WhoIs human over a cookie token", async () => {
    const { base } = await harness();
    const reader = await enrollAgent(base, ["read"]);
    const palette = await call(base, "/v1/palette", {
      method: "PUT",
      json: { palette: "black" },
      headers: { cookie: `draugh_key=${reader}` },
    });
    expect(palette.status).toBe(200);
  });

  it("uses a valid cookie token as the caller and applies the cross-site check to it", async () => {
    const { base, desk } = await harness({ humans: new Map([["127.0.0.1", iid("tri@mac")]]) });
    const token = await enrollAgent(base, ["read", "write"]);
    const outsider = await rawRequest(desk.server, "203.0.113.9", "GET", "/v1/board", {
      cookie: `draugh_key=${token}`,
    });
    expect(outsider).toMatch(/^HTTP\/1\.1 401 /);
    const cookie = { cookie: `draugh_key=${token}` };
    const fromTailnet = await rawRequest(desk.server, "100.101.102.103", "GET", "/v1/board", cookie);
    expect(fromTailnet).toMatch(/^HTTP\/1\.1 200 /);
    const crossSite = await rawRequest(desk.server, "100.101.102.103", "POST", "/v1/test-card", {
      ...cookie,
      origin: "https://evil.example",
    });
    expect(crossSite).toMatch(/^HTTP\/1\.1 403 /);
    const sameSite = await rawRequest(desk.server, "100.101.102.103", "POST", "/v1/test-card", {
      ...cookie,
      origin: "http://desk",
    });
    expect(sameSite).toMatch(/^HTTP\/1\.1 200 /);
    const forged = await rawRequest(desk.server, "100.101.102.103", "GET", "/v1/board", {
      cookie: "draugh_key=forged",
    });
    expect(forged).toMatch(/^HTTP\/1\.1 401 /);
  });
});

describe("adapters/http/server authenticate hook", () => {
  const edgeUser = { kind: "human", instance: iid("edge@cloud"), scopes: new Set<Scope>(["read", "write"]) } as const;

  it("omits the layout owner for read-only humans and agents with write access", async () => {
    const { base } = await harness({
      authenticate: async (req) => (req.headers["x-reader"] ? { ...edgeUser, scopes: new Set<Scope>(["read"]) } : null),
    });
    const token = await enrollAgent(base, ["read", "write"]);
    for (const request of [{ headers: { "x-reader": "yes" } }, { token }]) {
      const response = await call(base, "/v1/board", request);
      expect(response.status).toBe(200);
      expect(response.headers.has("X-Draugh-Layout-Owner")).toBe(false);
    }
  });

  it("lets the hook's caller win and falls through to built-in auth on null", async () => {
    const { base } = await harness({
      humans: new Map(),
      authenticate: async (req) => (req.headers["x-edge-user"] === "tri" ? edgeUser : null),
    });
    expect((await call(base, "/v1/board", { headers: { "x-edge-user": "tri" } })).status).toBe(200);
    expect((await call(base, "/v1/board", { headers: { "x-edge-user": "tri" }, token: "forged" })).status).toBe(200);
    expect((await call(base, "/v1/board")).status).toBe(401);
    const forged = await call(base, "/v1/board", { token: "forged" });
    expect(forged.status).toBe(401);
    expect((await bodyAs<ErrorBody>(forged)).error.message).toBe("invalid or revoked bearer token; enroll again");
    const human = await harness({ authenticate: async () => null });
    expect((await call(human.base, "/v1/board")).status).toBe(200);
  });
});

describe("adapters/http/server basePath", () => {
  const webDistDir = mkdtempSync(join(tmpdir(), "desk-web-base-"));
  mkdirSync(join(webDistDir, "assets"));
  writeFileSync(join(webDistDir, "index.html"), '<head><script src="/assets/app.js"></script></head>');
  writeFileSync(join(webDistDir, "assets", "app.js"), 'x="/assets/y"</head>');

  it("routes with or without the prefix and points index.html at it", async () => {
    const { base } = await harness({ basePath: "u/tri/", webDistDir });
    expect((await call(base, "/u/tri/health")).status).toBe(200);
    expect((await call(base, "/health")).status).toBe(200);
    expect(await (await call(base, "/u/tri")).text()).toBe(
      '<head><script src="/u/tri/assets/app.js"></script>' +
        '<script>window.__DRAUGH_BASE_PATH__="/u/tri";</script></head>',
    );
    expect((await call(base, "/")).status).toBe(200);
    expect(await (await call(base, "/u/tri/assets/app.js")).text()).toBe('x="/assets/y"</head>');
    const token = await enrollAgent(base, ["read"]);
    const res = await call(base, `/u/tri/v1/board?key=${token}`, { redirect: "manual" });
    expect(res.headers.get("location")).toBe("/u/tri/v1/board");
    expect(res.headers.get("set-cookie")).toContain("; Path=/u/tri;");
  });

  it("leaves index.html untouched at the origin root", async () => {
    const { base } = await harness({ webDistDir });
    expect(await (await call(base, "/")).text()).toBe('<head><script src="/assets/app.js"></script></head>');
  });

  it("strips the prefix from absolute-form request targets", async () => {
    const { desk } = await harness({ basePath: "/u/tri" });
    expect(await rawRequest(desk.server, "127.0.0.1", "GET", "http://desk/u/tri/health")).toMatch(/^HTTP\/1\.1 200 /);
  });
});

describe("adapters/http/server /p/:id permalinks", () => {
  const cards = [makeCard("plan", { title: "Plan <v2>" })];

  it("serves the newest revision at the same permalink without granting access", async () => {
    const humans = new Map(LOOPBACK_HUMAN);
    const { base } = await harness({ humans, cards });
    const token = await enrollAgent(base, ["read", "edit"]);
    humans.clear();
    const title = async () => (await call(base, "/p/plan", { token })).text();
    expect(await title()).toContain("<title>Plan &lt;v2&gt; · Draugh</title>");
    const update = await call(base, "/v1/cards/plan", {
      method: "PUT",
      token,
      json: { kind: "html", title: "Revised", content: "new content" },
      headers: { "if-match": cards[0]!.baseVersion, "idempotency-key": "later" },
    });
    expect(update.status).toBe(200);
    expect(await title()).toContain("<title>Revised · Draugh</title>");
    expect((await call(base, "/p/plan")).status).toBe(401);
  });

  it("renders a standalone page with OpenGraph and Twitter tags around the sandboxed card", async () => {
    const { base } = await harness({ cards });
    const res = await call(base, "/p/plan");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe(
      `default-src 'none'; style-src 'unsafe-inline'; frame-src ${SANDBOX_ORIGIN}; base-uri 'none'; form-action 'none'`,
    );
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain("<title>Plan &lt;v2&gt; · Draugh</title>");
    expect(html).toContain(`<meta property="og:image" content="${base}/v1/cards/plan?png=1">`);
    expect(html).toContain('<meta property="og:description" content="Draugh html card">');
    expect(html).toContain(`<iframe src="${SANDBOX_ORIGIN}/s/plan"`);
    expect((await call(base, "/p/missing")).status).toBe(404);
    expect((await call(base, "/p/Bad%20Id")).status).toBe(400);
  });

  it("uses the forwarded origin only when trustProxy is enabled, along with base path and board scope", async () => {
    const untrusted = await harness({ cards, basePath: "/u/tri" });
    const untrustedHtml = await (
      await call(untrusted.base, "/u/tri/p/plan", {
        headers: { "x-forwarded-proto": "https", "x-forwarded-host": "evil.example" },
      })
    ).text();
    expect(untrustedHtml).toContain(`<link rel="canonical" href="${untrusted.base}/u/tri/p/plan">`);
    expect(untrustedHtml).not.toContain("evil.example");

    const { base } = await harness({ cards, basePath: "/u/tri", trustProxy: true });
    await call(base, "/v1/boards", { method: "POST", json: { projectId: "default", name: "Side" } });
    await call(base, "/v1/cards/note?board=side", {
      method: "PUT",
      headers: { "if-none-match": "*", "idempotency-key": "side-note" },
      json: { kind: "md", content: "# side" },
    });
    const html = await (
      await call(base, "/u/tri/p/note?board=side", {
        headers: { "x-forwarded-proto": "https", "x-forwarded-host": "desk.example" },
      })
    ).text();
    expect(html).toContain('<link rel="canonical" href="https://desk.example/u/tri/p/note?board=side">');
    expect(html).toContain(`<iframe src="${SANDBOX_ORIGIN}/s/note?board=side"`);
  });
});

const WS_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const WS_HEADERS: Readonly<Record<string, string>> = {
  upgrade: "websocket",
  connection: "Upgrade",
  "sec-websocket-key": WS_KEY,
  "sec-websocket-version": "13",
};

const rawUpgrade = async (
  server: Server,
  path: string,
  opts: {
    readonly headers?: Readonly<Record<string, string>>;
    readonly remoteAddress?: string;
    readonly done?: (raw: Buffer, client: ReturnType<typeof duplexPair>[1]) => boolean;
    readonly onSocket?: (socket: ReturnType<typeof duplexPair>[0]) => void;
  } = {},
): Promise<string> => {
  const [socket, client] = duplexPair();
  Object.defineProperty(socket, "remoteAddress", { value: opts.remoteAddress ?? "127.0.0.1" });
  server.emit("connection", socket);
  opts.onSocket?.(socket);
  const headers = Object.entries(opts.headers ?? WS_HEADERS)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join("");
  client.write(`GET ${path} HTTP/1.1\r\nHost: desk\r\n${headers}\r\n`);
  let raw = Buffer.alloc(0);
  for await (const chunk of client) {
    raw = Buffer.concat([raw, Buffer.from(chunk as Uint8Array)]);
    if (opts.done?.(raw, client) === true) break;
  }
  return raw.toString("latin1");
};

const openWs = async (url: string) => {
  const ws = new WebSocket(url);
  const messages: Array<unknown> = [];
  const waiters: Array<() => void> = [];
  ws.addEventListener("message", (event) => {
    messages.push(JSON.parse(String(event.data)));
    for (const wake of waiters.splice(0)) wake();
  });
  await new Promise<void>((done, fail) => {
    ws.addEventListener("open", () => done());
    ws.addEventListener("error", () => fail(new Error("websocket failed")));
  });
  const closed = new Promise<void>((done) => ws.addEventListener("close", () => done()));
  const waitFor = async (count: number): Promise<ReadonlyArray<unknown>> => {
    while (messages.length < count) await new Promise<void>((wake) => waiters.push(wake));
    return messages;
  };
  return { ws, waitFor, closed };
};

describe("adapters/http/server /v1/ws", () => {
  it("replays the backlog and streams live events as JSON text frames, holding one slot until close", async () => {
    const { base, bus, desk } = await harness();
    Effect.runSync(bus.shape.publish(makeEvent(5)));
    const { ws, waitFor, closed } = await openWs(`${base.replace("http", "ws")}/v1/ws?since=0`);
    expect(await waitFor(1)).toEqual([makeEvent(5)]);
    expect(desk.getHeldConnections()).toBe(1);
    Effect.runSync(bus.shape.publish(makeEvent(9, { type: "card.placed" })));
    expect((await waitFor(2))[1]).toEqual(makeEvent(9, { type: "card.placed" }));
    ws.close();
    await closed;
    await vi.waitFor(() => expect(desk.getHeldConnections()).toBe(0));
  });

  it("answers the handshake, pings as a heartbeat, and resumes from ?since=", async () => {
    const { desk, bus } = await harness();
    Effect.runSync(bus.shape.publish(makeEvent(5)));
    Effect.runSync(bus.shape.publish(makeEvent(6)));
    const raw = await rawUpgrade(desk.server, "/v1/ws?since=5", {
      done: (bytes) => bytes.includes(Buffer.from([0x89, 0])),
    });
    expect(raw.startsWith("HTTP/1.1 101 Switching Protocols\r\n")).toBe(true);
    expect(raw).toContain("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n");
    expect(raw).toContain(JSON.stringify(makeEvent(6)));
    expect(raw).not.toContain(JSON.stringify(makeEvent(5)));
  });

  it("rejects unknown paths, non-websocket upgrades, missing keys, strangers, and unknown boards", async () => {
    const { desk } = await harness({ humans: new Map() });
    expect(await rawUpgrade(desk.server, "/v1/nope")).toMatch(/^HTTP\/1\.1 404 Not Found\r\n/);
    const h2c = await rawUpgrade(desk.server, "/v1/ws", { headers: { ...WS_HEADERS, upgrade: "h2c" } });
    expect(h2c).toContain("route not found: upgrade /v1/ws");
    const { "sec-websocket-key": _key, ...keyless } = WS_HEADERS;
    const missingKey = await rawUpgrade(desk.server, "/v1/ws", { headers: keyless });
    expect(missingKey).toMatch(/^HTTP\/1\.1 400 /);
    expect(missingKey).toContain("missing Sec-WebSocket-Key");
    const anonymous = await rawUpgrade(desk.server, "/v1/ws");
    expect(anonymous).toMatch(/^HTTP\/1\.1 401 Unauthorized\r\n/);
    expect(anonymous).toContain("WWW-Authenticate: Bearer\r\n");
    const outside = await rawUpgrade(desk.server, "/v1/ws", { remoteAddress: "203.0.113.9" });
    expect(outside).toContain("Draugh accepts only tailnet and loopback clients");
    const human = await harness();
    expect(await rawUpgrade(human.desk.server, "/v1/ws?board=nope")).toMatch(/^HTTP\/1\.1 404 /);
    const token = await serviceGrant(human.auth, ["write"]);
    const scopeless = await rawUpgrade(human.desk.server, "/v1/ws", {
      headers: { ...WS_HEADERS, authorization: `Bearer ${token}` },
    });
    expect(scopeless).toMatch(/^HTTP\/1\.1 403 /);
  });

  it("opens anonymously in publicRead board mode and maps unexpected hook failures to 500", async () => {
    const open = await harness({ humans: new Map(), publicRead: "board" });
    const raw = await rawUpgrade(open.desk.server, "/v1/ws", { done: (bytes) => bytes.includes("\r\n\r\n") });
    expect(raw).toMatch(/^HTTP\/1\.1 101 /);
    const broken = await harness({
      authenticate: async () => {
        throw new Error("edge down");
      },
    });
    expect(await rawUpgrade(broken.desk.server, "/v1/ws")).toMatch(/^HTTP\/1\.1 500 /);
  });

  it("ends live sockets on closeAllConnections and drops a socket that errors", async () => {
    const { base, desk } = await harness();
    const { closed } = await openWs(`${base.replace("http", "ws")}/v1/ws`);
    desk.server.closeAllConnections();
    await closed;
    await vi.waitFor(() => expect(desk.getHeldConnections()).toBe(0));

    let socket: ReturnType<typeof duplexPair>[0] | null = null;
    const raw = await rawUpgrade(desk.server, "/v1/ws", {
      onSocket: (s) => {
        socket = s;
      },
      done: (bytes) => bytes.includes("\r\n\r\n"),
    });
    expect(raw).toMatch(/^HTTP\/1\.1 101 /);
    const live = socket as ReturnType<typeof duplexPair>[0] | null;
    live?.emit("error", new Error("reset"));
    expect(live?.destroyed).toBe(true);
  });

  it("ignores non-close client frames and stops the heartbeat once the socket closes", async () => {
    const { base, desk, bus } = await harness();
    let sent = false;
    const raw = await rawUpgrade(desk.server, "/v1/ws?since=0", {
      done: (bytes, client) => {
        if (!sent && bytes.includes("\r\n\r\n")) {
          sent = true;
          client.write(Buffer.from([0x81, 0x80, 1, 2, 3, 4]));
          setTimeout(() => Effect.runSync(bus.shape.publish(makeEvent(7))), 30);
        }
        return bytes.includes('"seq":7');
      },
    });
    expect(raw).toContain('"seq":7');

    const started = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");
    const { ws, closed } = await openWs(`${base.replace("http", "ws")}/v1/ws`);
    const heartbeats = started.mock.results.map((result) => result.value as unknown);
    ws.close();
    await closed;
    await vi.waitFor(() => expect(desk.getHeldConnections()).toBe(0));
    await vi.waitFor(() => expect(cleared.mock.calls.some(([handle]) => heartbeats.includes(handle))).toBe(true));
    started.mockRestore();
    cleared.mockRestore();
  });

  it("ends the socket when the event feed ends, and closeAllConnections still ends plain HTTP streams", async () => {
    const { base, desk, workspace, auth } = await harness();
    const finite = createDeskHttpServer({
      workspace: {
        ...workspace,
        main: {
          ...workspace.main,
          subscribeEvents: () => ({
            async *[Symbol.asyncIterator]() {
              yield makeEvent(1);
            },
          }),
        },
      },
      auth,
      tailnetOnly: true,
      sandboxOrigin: SANDBOX_ORIGIN,
    });
    const raw = await rawUpgrade(finite.server, "/v1/ws");
    expect(raw).toMatch(/^HTTP\/1\.1 101 /);
    expect(raw).toContain('"seq":1');
    expect(finite.getHeldConnections()).toBe(0);

    const sse = await call(base, "/v1/stream?since=0");
    const reading = readUntil(sse, "never sent").catch(() => "terminated");
    await vi.waitFor(() => expect(desk.getHeldConnections()).toBe(1));
    desk.server.closeAllConnections();
    expect(await reading).toBeTypeOf("string");
  });

  it("only reveals status to humans for the exact submitted review and current Board binding", async ({
    onTestFinished,
  }) => {
    const relayDir = mkdtempSync(join(tmpdir(), "desk-receipts-"));
    onTestFinished(() => rmSync(relayDir, { recursive: true, force: true }));
    const { base, bus, workspace } = await harness({ relayDir });
    const receipt = await bodyAs<{ seq: number }>(
      await call(base, "/v1/feedback/submit", { method: "POST", json: { message: "review" } }),
    );
    const path = "/v1/feedback/status?seq=" + receipt.seq;
    const token = await enrollAgent(base, ["read"]);
    expect((await call(base, path, { token })).status).toBe(403);
    expect(await body(await call(base, "/v1/feedback/status"))).toMatchObject({
      error: { message: "expected positive review seq" },
    });
    expect((await call(base, "/v1/feedback/status?seq=0")).status).toBe(400);
    await Effect.runPromise(bus.shape.publish(makeEvent(2)));
    expect(await body(await call(base, "/v1/feedback/status?seq=2"))).toMatchObject({
      error: { message: "review not found" },
    });
    expect((await call(base, "/v1/feedback/status?seq=2")).status).toBe(404);
    expect((await call(base, path + "0")).status).toBe(404);
    const replay = vi.spyOn(workspace.main, "replayEvents");
    const status = async () => body(await call(base, path));
    expect(await status()).toEqual({ status: "blocked" });
    expect(replay).toHaveBeenCalledWith(receipt.seq - 1, expect.anything(), "reviews");
    expect(readdirSync(relayDir)).toEqual([]);
    using db = new DatabaseSync(join(relayDir, "routes.sqlite"));
    db.exec(`create table routes (board, binding, generation, cursor);
      create table deliveries(binding, seq, status);
      insert into routes values ('main','current','wrong',0);
      insert into deliveries values ('former',1,'read'), ('current',2,'checking')`);
    expect(await status()).toEqual({ status: "blocked" });
    const side = await bodyAs<{ generation: string }>(
      await call(base, "/v1/boards", { method: "POST", json: { name: "Side", projectId: "default" } }),
    );
    await call(base, "/v1/feedback/submit?board=side", { method: "POST", json: { message: "side note" } });
    db.prepare("insert into routes values('side','former',?,0)").run(side.generation);
    expect(await body(await call(base, path + "&board=side"))).toEqual({ status: "read" });
    db.exec("update routes set generation='main'");
    expect(await status()).toEqual({ status: "saved" });
    db.exec("insert into deliveries values ('current',1,'accepted')");
    expect(await status()).toEqual({ status: "accepted" });
    db.exec("update deliveries set status='read' where seq=1");
    expect(await status()).toEqual({ status: "read" });
    db.exec("update routes set binding='new', cursor=1");
    expect(await status()).toEqual({ status: "blocked" });
  });

  it("validates review retry keys from the HTTP header before submitting", async () => {
    const { base, bus } = await harness();
    const res = await call(base, "/v1/feedback/submit", {
      method: "POST",
      headers: { "Idempotency-Key": "a".repeat(129) },
      json: { message: "review" },
    });
    expect(res.status).toBe(400);
    expect(await body(res)).toMatchObject({ error: { message: "submit feedback failed validation" } });
    expect(bus.log).toEqual([]);
  });

  it("POST /v1/feedback/submit batches open human marks and refuses agents", async () => {
    const { base } = await harness({
      marks: [makeMark("m1", { seq: 1 }), makeMark("m2", { seq: 2 })],
    });
    const token = await enrollAgent(base, ["read", "write"]);
    expect((await call(base, "/v1/feedback/submit", { method: "POST", token, json: {} })).status).toBe(403);
    const ok = await call(base, "/v1/feedback/submit", { method: "POST", json: { message: "batch 1" } });
    expect(ok.status).toBe(200);
    const receipt = await bodyAs<{ seq: number }>(ok);
    expect(receipt).toMatchObject({ count: 2, markIds: ["m1", "m2"] });
    expect(await body(await call(base, "/v1/feedback/status?seq=" + receipt.seq))).toEqual({ status: "saved" });
    const list = await bodyAs<{ items: ReadonlyArray<{ id: string; submittedAt?: string }> }>(
      await call(base, "/v1/marks?status=open"),
    );
    expect(list.items.every((item) => typeof item.submittedAt === "string")).toBe(true);
  });
});

describe("adapters/http/server security hardening", () => {
  const cards = [makeCard("hero", { title: "Hero" })];

  it("blocks Cross-Site WebSocket Hijacking (CSWSH) on /v1/ws and cross-origin SSE on /v1/stream", async () => {
    const { base, desk } = await harness({ allowedOrigins: ["https://embed.example"] });

    const evilWs = await rawUpgrade(desk.server, "/v1/ws", {
      headers: { ...WS_HEADERS, origin: "https://evil.example" },
    });
    expect(evilWs).toMatch(/^HTTP\/1\.1 403 Forbidden\r\n/);
    expect(evilWs).toContain("cross-origin WebSocket upgrades are not accepted");

    const opaqueWs = await rawUpgrade(desk.server, "/v1/ws", {
      headers: { ...WS_HEADERS, origin: "null" },
    });
    expect(opaqueWs).toMatch(/^HTTP\/1\.1 403 Forbidden\r\n/);

    const ftpWs = await rawUpgrade(desk.server, "/v1/ws", {
      headers: { ...WS_HEADERS, origin: "ftp://desk" },
    });
    expect(ftpWs).toMatch(/^HTTP\/1\.1 403 Forbidden\r\n/);

    const sameOriginWs = await rawUpgrade(desk.server, "/v1/ws", {
      headers: { ...WS_HEADERS, origin: "http://desk" },
      done: (bytes) => bytes.includes("\r\n\r\n"),
    });
    expect(sameOriginWs).toMatch(/^HTTP\/1\.1 101 /);

    const embedOriginWs = await rawUpgrade(desk.server, "/v1/ws", {
      headers: { ...WS_HEADERS, origin: "https://embed.example" },
      done: (bytes) => bytes.includes("\r\n\r\n"),
    });
    expect(embedOriginWs).toMatch(/^HTTP\/1\.1 101 /);

    const evilSse = await call(base, "/v1/stream", { headers: { origin: "https://evil.example" } });
    expect(evilSse.status).toBe(403);
    expect(await evilSse.text()).toContain("cross-origin event streams are not accepted");
    const okSse = await call(base, "/v1/stream", { headers: { origin: "https://embed.example" } });
    expect(okSse.status).toBe(200);
    expect(okSse.headers.get("x-frame-options")).toBe("DENY");
    expect(okSse.headers.get("referrer-policy")).toBe("no-referrer");
    await okSse.body?.cancel();
  });

  it("emits signed render tokens on /v1/board and /p/:id when publicRead is off and refreshes cached snapshots", async () => {
    let nowMs = 10_000;
    const now = () => nowMs;
    const codec = createRenderTokenCodec({ ttlMs: 1_000, now });
    const { base } = await harness({
      cards,
      signRenderToken: codec.sign,
      renderTokenTtlMs: codec.ttlMs,
      now,
    });
    const boardRes = await call(base, "/v1/board");
    expect([boardRes.status, boardRes.headers.get("x-desk-cache")]).toEqual([200, "miss"]);
    const snap = await bodyAs<{ readonly cards: ReadonlyArray<{ readonly url: string }> }>(boardRes);
    const url = new URL(snap.cards[0]!.url);
    const rt = url.searchParams.get("rt");
    expect(rt).not.toBeNull();
    expect(codec.verify(rt!, { boardId: "main" as never, cardId: "hero" as never, rev: null })).toBe(true);

    nowMs = 10_499;
    expect((await call(base, "/v1/board")).headers.get("x-desk-cache")).toBe("hit");
    nowMs = 10_500;
    expect((await call(base, "/v1/board")).headers.get("x-desk-cache")).toBe("miss");
    nowMs = 11_100;
    expect((await call(base, "/v1/board")).headers.get("x-desk-cache")).toBe("miss");

    const permalinkRes = await call(base, "/p/hero");
    expect(permalinkRes.status).toBe(200);
    expect(permalinkRes.headers.get("x-frame-options")).toBe("DENY");
    expect(permalinkRes.headers.get("referrer-policy")).toBe("no-referrer");
    const permalinkBody = await permalinkRes.text();
    const match = /src="http:\/\/127\.0\.0\.1:4243\/s\/hero\?rt=([^"]+)"/.exec(permalinkBody);
    expect(match?.[1]).toBeTruthy();
    expect(codec.verify(decodeURIComponent(match![1]!), { boardId: "main" as never, cardId: "hero" as never })).toBe(
      true,
    );

    const pub = await harness({
      cards,
      publicRead: "board",
      signRenderToken: codec.sign,
      renderTokenTtlMs: codec.ttlMs,
      now,
    });
    const pubFirst = await call(pub.base, "/v1/board");
    const pubBoard = await bodyAs<{ readonly cards: ReadonlyArray<{ readonly url: string }> }>(pubFirst);
    expect(pubBoard.cards[0]!.url).toBe(`${SANDBOX_ORIGIN}/s/hero`);
    nowMs += 10_000_000;
    expect((await call(pub.base, "/v1/board")).headers.get("x-desk-cache")).toBe("hit");
  });

  it("adds security headers across API, UI, permalink, and no-store on /auth/* routes", async () => {
    const webDistDir = mkdtempSync(join(tmpdir(), "desk-sec-hdr-"));
    writeFileSync(join(webDistDir, "index.html"), "<!doctype html><title>UI</title>");
    const { base } = await harness({ cards, webDistDir });

    const api = await call(base, "/health");
    expect(api.headers.get("x-frame-options")).toBe("DENY");
    expect(api.headers.get("referrer-policy")).toBe("no-referrer");
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");

    const ui = await call(base, "/");
    expect(ui.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(ui.headers.get("referrer-policy")).toBe("no-referrer");
    expect(ui.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");

    const enroll = await requestAccess(base, { name: "hdr", label: "bot", host: "bot", requestedScopes: ["read"] });
    expect(enroll.status).toBe(200);
    expect(enroll.headers.get("cache-control")).toBe("no-store");
    const ticket = await enrollmentData<Ticket>(enroll);

    const poll = await claimAccess(base, ticket.enrollmentId);
    expect(poll.headers.get("cache-control")).toBe("no-store");

    const approve = await call(base, "/auth/approve", {
      method: "POST",
      json: { userCode: ticket.userCode, scopes: ["read"] },
    });
    expect(approve.headers.get("cache-control")).toBe("no-store");

    const grants = await call(base, "/auth/grants");
    expect(grants.headers.get("cache-control")).toBe("no-store");

    const revoke = await call(base, "/auth/revoke", { method: "POST", json: { instance: "hdr@bot" } });
    expect(revoke.headers.get("cache-control")).toBe("no-store");

    const authErr = await claimAccess(base, "does-not-exist");
    expect(authErr.status).toBe(404);
    expect(authErr.headers.get("cache-control")).toBe("no-store");

    const apiErr = await call(base, "/v2/nope");
    expect(apiErr.status).toBe(404);
    expect(apiErr.headers.get("cache-control")).toBeNull();
  });

  it("enforces HoldGate cap on POST /mcp wait_for_feedback and releases slots on client disconnect", async () => {
    const { base, desk } = await harness();
    const token = await enrollAgent(base, ["read"]);
    const mcpWait = (timeoutSec: number, signal?: AbortSignal) =>
      call(base, "/mcp", {
        method: "POST",
        token,
        ...(signal === undefined ? {} : { signal }),
        json: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "wait_for_feedback", arguments: { timeoutSec } },
        },
      });

    const instant = await bodyAs<{ readonly result: { readonly isError?: boolean } }>(await mcpWait(0));
    expect(instant.result.isError).toBeUndefined();
    expect(desk.getHeldConnections()).toBe(0);

    const aborts = Array.from({ length: MAX_HOLD_CONNECTIONS }, () => new AbortController());
    const waiters = aborts.map((c) => mcpWait(60, c.signal).catch(() => null));
    await expect.poll(() => desk.getHeldConnections()).toBe(MAX_HOLD_CONNECTIONS);

    const instantFull = await bodyAs<{ readonly result: { readonly isError?: boolean } }>(await mcpWait(0));
    expect(instantFull.result.isError).toBeUndefined();

    const overflow = await bodyAs<RpcBody>(await mcpWait(10));
    expect(overflow.result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining(`held-connection cap (${MAX_HOLD_CONNECTIONS}) reached`) }],
    });

    for (const c of aborts) c.abort();
    await Promise.all(waiters);
    await expect.poll(() => desk.getHeldConnections()).toBe(0);
  });

  it.each(["/v1/stream", "/v1/marks?wait=60", "/v1/ws"])(
    "holds no slot for a client that leaves %s before it is signed in",
    async (path) => {
      const { base, desk } = await harness({
        authenticate: async ({ socket }) => {
          socket.destroy();
          await once(socket, "close");
          return humanCaller;
        },
      });
      await rawRequest(desk.server, "127.0.0.1", "GET", path, path === "/v1/ws" ? WS_HEADERS : {}).catch(() => "");
      expect(await body(await call(base, "/health"))).toMatchObject({ heldConnections: 0 });
    },
  );

  it("holds no slot for an enrollment poller that leaves while its body is read", async () => {
    const { base, desk } = await harness();
    const ticket = await enrollmentData<Ticket>(
      await requestAccess(base, { name: "p", label: "0", host: "h", requestedScopes: ["read"] }),
    );
    desk.server.prependOnceListener("request", (req, res) => req.once("end", () => res.emit("close")));
    const abort = new AbortController();
    const polling = claimAccess(base, ticket.enrollmentId, 60, abort.signal).catch(() => null);
    const left = await Promise.race([polling, new Promise((resolve) => setTimeout(resolve, 1_000, "still waiting"))]);
    abort.abort();
    expect(left).not.toBe("still waiting");
    expect(desk.getHeldConnections()).toBe(0);
  });

  it("caps pending MCP enrollment tickets and cleans up disconnected enrollment pollers", async () => {
    const { base, desk } = await harness();
    const first = await enrollmentData<Ticket>(
      await requestAccess(base, { name: "p", label: "0", host: "h", requestedScopes: ["read"] }),
    );

    const abort = new AbortController();
    const polling = claimAccess(base, first.enrollmentId, 60, abort.signal).catch(() => null);
    await expect.poll(() => desk.getHeldConnections()).toBe(1);
    abort.abort();
    await polling;
    await expect.poll(() => desk.getHeldConnections()).toBe(0);

    for (let i = 1; i < 64; i += 1) {
      const res = await requestAccess(base, { name: "p", label: String(i), host: "h", requestedScopes: ["read"] });
      expect(res.status).toBe(200);
    }
    const capped = await requestAccess(base, { name: "p", label: "64", host: "h", requestedScopes: ["read"] });
    expect(capped.status).toBe(503);
    expect(capped.headers.get("retry-after")).toBe("60");
    expect(capped.headers.get("cache-control")).toBe("no-store");
  });

  it("streams /a/:id with immutable ETag and 304 Not Modified, and caches immutable /assets/* without re-statting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-perf-http-"));
    const webDir = join(dir, "web");
    const assetsDir = join(dir, "assets");
    mkdirSync(join(webDir, "assets"), { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<title>v1</title>");
    writeFileSync(join(webDir, "assets", "bundle-abc123.js"), "export const v = 1;\n".repeat(30));
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6]);
    writeFileSync(join(assetsDir, "shot.png"), pngBytes);

    const { base } = await harness({ webDistDir: webDir, assetsDir });

    const first = await call(base, "/a/shot.png");
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const assetEtag = first.headers.get("etag");
    expect(assetEtag).toBe('"shot.png-12"');
    expect(Buffer.from(await first.arrayBuffer()).equals(pngBytes)).toBe(true);

    const notModAsset = await call(base, "/a/shot.png", {
      headers: { "if-none-match": `"other", W/${String(assetEtag)}` },
    });
    expect(notModAsset.status).toBe(304);
    expect(notModAsset.headers.get("etag")).toBe(assetEtag);
    expect(notModAsset.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(await notModAsset.text()).toBe("");

    const bundle = await call(base, "/assets/bundle-abc123.js");
    expect(bundle.status).toBe(200);
    expect(bundle.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const bundleEtag = bundle.headers.get("etag") ?? "";
    expect(bundleEtag).toMatch(/^W\/"/);
    const strongForm = bundleEtag.slice(2);
    const notModBundle = await call(base, "/assets/bundle-abc123.js", {
      headers: { "if-none-match": `"miss", ${strongForm}` },
    });
    expect(notModBundle.status).toBe(304);
    expect(notModBundle.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    rmSync(join(webDir, "assets", "bundle-abc123.js"));
    const cachedBundle = await call(base, "/assets/bundle-abc123.js");
    expect(cachedBundle.status).toBe(200);
    expect(await cachedBundle.text()).toContain("export const v = 1;");

    const index = await call(base, "/");
    expect(index.headers.get("cache-control")).toBe("no-store");
    expect(await index.text()).toBe("<title>v1</title>");
    writeFileSync(join(webDir, "index.html"), "<title>v2-updated</title>");
    expect(await (await call(base, "/")).text()).toBe("<title>v2-updated</title>");
    rmSync(dir, { recursive: true, force: true });
  });

  it("compresses large incremental and projected Boards without reusing the full Board response", async () => {
    const { base } = await harness({ cards: Array.from({ length: 12 }, (_, i) => makeCard(`card-${i}`)) });
    for (const path of ["/v1/board?since=0", "/v1/board?fields=cards", "/v1/board?since=0&fields=cards"]) {
      const get = (encoding: string) => call(base, path, { headers: { "accept-encoding": encoding } });
      const plain = await get("identity");
      expect(plain.headers.get("content-encoding")).toBeNull();
      expect(plain.headers.get("vary")).toBe("Accept-Encoding");
      const raw = await plain.text();
      expect(JSON.parse(raw).cards).toHaveLength(12);
      for (const encoding of ["gzip", "br"]) {
        const res = await get(encoding);
        expect(res.headers.get("content-encoding")).toBe(encoding);
        expect(res.headers.get("vary")).toBe("Accept-Encoding");
        expect(res.headers.get("cache-control")).toBe("private, no-cache");
        expect(res.headers.get("etag")).toBeNull();
        expect(Number(res.headers.get("content-length"))).toBeLessThan(Buffer.byteLength(raw));
        expect(await res.text()).toBe(raw);
      }
    }
    const small = await call(base, "/v1/board?since=999", { headers: { "accept-encoding": "gzip" } });
    expect(small.headers.get("content-encoding")).toBeNull();
    expect(await body(small)).toMatchObject({ cards: [] });
  });

  it("starts compressing incremental Boards at 1024 UTF-8 bytes", async () => {
    const read = async (title: string) => {
      const { base } = await harness({ cards: [makeCard("hero", { title })] });
      return call(base, "/v1/board?since=0", { headers: { "accept-encoding": "gzip" } });
    };
    const fixed = Buffer.byteLength(await (await read("")).text());
    const title = "é" + "a".repeat(1023 - fixed - 2);
    expect((await read(title)).headers.get("content-encoding")).toBeNull();
    expect((await read(title + "b")).headers.get("content-encoding")).toBe("gzip");
  });

  it("negotiates br and gzip on GET /v1/board and shares serialized SSE and WS frames per event", async () => {
    const { base } = await harness({ cards: [makeCard("hero", { title: "Hero ".repeat(40) })] });
    const rawGet = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>(
        (done, fail) => {
          const req = httpRequest(`${base}${path}`, { method: "GET", headers }, (res) => {
            const chunks: Array<Buffer> = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () =>
              done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
            );
          });
          req.on("error", fail);
          req.end();
        },
      );

    const br = await rawGet("/v1/board", { "accept-encoding": "gzip, br" });
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers["vary"]).toBe("Accept-Encoding");
    expect(JSON.parse(brotliDecompressSync(br.body).toString("utf8"))).toMatchObject({ seq: 1 });

    const gz = await rawGet("/v1/board", { "accept-encoding": "gzip" });
    expect(gz.status).toBe(200);
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(JSON.parse(gunzipSync(gz.body).toString("utf8"))).toMatchObject({ seq: 1 });

    const notMod = await rawGet("/v1/board", {
      "accept-encoding": "br",
      "if-none-match": String(br.headers["etag"]),
    });
    expect(notMod.status).toBe(304);
    expect(notMod.headers["content-encoding"]).toBeUndefined();
    expect(notMod.headers["vary"]).toBe("Accept-Encoding");

    const ev = makeEvent(7);
    const sse1 = formatSseFrame(ev);
    const sse2 = formatSseFrame(ev);
    expect(sse1).toBe(sse2);
    expect(sse1.toString("utf8")).toContain("id: 7\nevent: card.written\n");
    const ws1 = formatWsFrame(ev);
    const ws2 = formatWsFrame(ev);
    expect(ws1).toBe(ws2);
    expect(ws1.toString("utf8")).toContain('"seq":7');

    const unsaved = [
      makeEvent(0, { type: "workspace.updated" }),
      makeEvent(7, { type: "viewport.focus" }),
      makeEvent(7, { type: "trace.updated" }),
    ];
    for (const event of unsaved) expect(formatSseFrame(event).toString("utf8")).toMatch(/^event: /);
  });

  it("stops pumping immediately on close without writing late events or calling return twice", async () => {
    let closeListener!: () => void;
    let resolvePending!: (result: IteratorResult<ReturnType<typeof makeEvent>>) => void;
    let returnCalls = 0;
    const written: Array<number> = [];
    const caller = { kind: "human" as const, instance: iid("tri@mac"), scopes: new Set<Scope>(["read"]) };
    const pumping = pumpEvents({
      handlers: {
        subscribeEvents: () => ({
          [Symbol.asyncIterator]: () => {
            let calls = 0;
            return {
              next: () => {
                calls += 1;
                if (calls === 1) return Promise.resolve({ done: false, value: makeEvent(1) });
                return new Promise((resolve) => {
                  resolvePending = resolve;
                });
              },
              return: () => {
                returnCalls += 1;
                return Promise.resolve({ done: true, value: undefined });
              },
            };
          },
        }),
      },
      caller,
      since: 0,
      write: (event) => written.push(event.seq),
      onClose: (listener) => {
        closeListener = listener;
      },
    });

    await expect.poll(() => written).toEqual([1]);
    closeListener();
    await pumping;
    expect(returnCalls).toBe(1);

    resolvePending({ done: false, value: makeEvent(2) });
    await Promise.resolve();
    await Promise.resolve();
    expect(written).toEqual([1]);
    expect(returnCalls).toBe(1);

    const finiteWritten: Array<unknown> = [];
    await pumpEvents({
      handlers: {
        subscribeEvents: () => ({
          [Symbol.asyncIterator]: () => {
            let step = 0;
            return {
              next: () => {
                step += 1;
                return Promise.resolve(
                  step === 1 ? { done: false, value: makeEvent(9) } : { done: true, value: undefined },
                );
              },
            };
          },
        }),
      },
      caller,
      since: 0,
      write: (event) => finiteWritten.push(event),
      onClose: () => undefined,
    });
    expect(finiteWritten).toEqual([makeEvent(9)]);
  });
});

describe("PDF export", () => {
  const alpha = makeCard("alpha", { content: "x".repeat(9000) });
  const beta = makeCard("beta", { rev: 4 });
  const pin = ({ id, rev, baseVersion }: CardRecord) => ({ id, rev, baseVersion });
  const post = (base: string, cards: ReadonlyArray<ReturnType<typeof pin>>, suffix = "") =>
    call(base, "/v1/cards/pdf" + suffix, { method: "POST", json: { palette: "peach", cards } });

  const failure = async (pending: Promise<Response>, status: number, message: string) => {
    const response = await pending;
    expect(response.status).toBe(status);
    expect((await bodyAs<ErrorBody>(response)).error.message).toContain(message);
  };

  it("prints raw Cards once, in request order, on the requested Board only", async () => {
    const rendered: string[] = [];
    const { base, workspace } = await harness({
      cards: [alpha, beta],
      renderPdf: async (cards, palette) => {
        rendered.push(palette, ...cards.map((card) => card.content));
        return Buffer.from("%PDF-fixture");
      },
    });
    const pins = [pin(beta), pin(alpha)];
    await workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "Side" }, humanCaller);
    await failure(post(base, pins, "?board=side"), 404, "beta is no longer available");
    await failure(post(base, [pin(alpha), { ...pin(beta), rev: 3 }]), 409, "beta changed");
    expect((await post(base, [{ ...pin(alpha), baseVersion: beta.baseVersion }])).status).toBe(409);
    await failure(post(base, []), 400, "PDF selection");
    await failure(post(base, [pin(alpha), pin(alpha)]), 400, "each Card only once");
    const tooMany = Array.from({ length: 13 }, (_, i) => pin(makeCard("card" + i)));
    expect((await post(base, tooMany)).status).toBe(400);
    expect((await post(base, Array(40).fill(pin(alpha)))).status).toBe(413);
    const res = await post(base, pins);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="main.pdf"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).toBe("%PDF-fixture");
    expect(rendered).toEqual(["peach", beta.content, alpha.content]);
  });

  it("requires authenticated Board read access even in public mode", async () => {
    const { base, auth } = await harness({ humans: new Map(), publicRead: "full", cards: [alpha] });
    expect((await post(base, [pin(alpha)])).status).toBe(401);
    const granted = await serviceGrant(auth, ["read"], "reader");
    await failure(
      call(base, "/v1/cards/pdf", { method: "POST", token: granted, json: { cards: [pin(alpha)], palette: "night" } }),
      503,
      "unavailable",
    );
    const token = await serviceGrant(auth, ["write"]);
    expect((await call(base, "/v1/cards/pdf", { method: "POST", token })).status).toBe(403);
  });

  it("rejects unsupported or oversized Cards before Chromium and caps the download", async () => {
    const square = (id: string, side: number) => makeCard(id, { frame: { ...alpha.frame, w: side, h: side } });
    const large = square("large", 4096);
    const huge = square("huge", 4097);
    const other = square("other", 3000);
    const shader = makeCard("fx", { kind: "shader" });
    const instance = makeCard("button", { content: instanceContent({ source: "alpha", values: {} }) });
    const first = makeCard("one", { content: "a".repeat(2 ** 21) });
    const second = makeCard("two", { content: "b".repeat(2 ** 21) });
    let prints = 0;
    const { base } = await harness({
      cards: [alpha, large, huge, shader, instance, first, second, other],
      renderPdf: async () => {
        prints++;
        return Buffer.alloc(MAX_BODY_BYTES + 1);
      },
    });
    for (const card of [shader, instance, huge]) await failure(post(base, [pin(card)]), 400, card.id);
    await failure(post(base, [pin(large), pin(other)]), 413, "24 megapixels");
    expect((await post(base, [pin(first), pin(second), pin(alpha)])).status).toBe(413);
    expect(prints).toBe(0);
    await failure(post(base, [pin(first), pin(second)]), 413, "16 MiB");
    expect((await post(base, [pin(large)])).status).toBe(413);
    expect(prints).toBe(2);
  });

  it("allows the exact pixel and download limits and treats code containing instance markup as code", async () => {
    const cards = ["a", "b"].map((id) =>
      makeCard(id, {
        kind: "code",
        content: instanceContent({ source: "hero", values: {} }),
        frame: { ...alpha.frame, w: 4000, h: 3000 },
      }),
    );
    const { base } = await harness({ cards, renderPdf: async () => Buffer.alloc(MAX_BODY_BYTES) });
    const res = await post(base, cards.map(pin));
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBe(MAX_BODY_BYTES);
  });

  it("rejects concurrent jobs and releases the renderer after failure", async () => {
    let overlapping: number | undefined;
    let count = 0;
    const { base } = await harness({
      cards: [alpha],
      renderPdf: async () => {
        if (count++ > 0) return Buffer.from("%PDF");
        overlapping = (await post(base, [pin(alpha)])).status;
        return Buffer.alloc(MAX_BODY_BYTES + 1);
      },
    });
    expect((await post(base, [pin(alpha)])).status).toBe(413);
    expect(overlapping).toBe(503);
    expect((await post(base, [pin(alpha)])).status).toBe(200);
  });
});

describe("adapters/http/server opt-in batch, projection, cursor pagination, and NDJSON", () => {
  it("fetches multiple cards in one request via GET /v1/cards?ids= with raw, fields, and NDJSON", async () => {
    const longContent = "x".repeat(9000);
    const { base } = await harness({
      cards: [
        makeCard("alpha", { title: "Alpha", content: longContent }),
        makeCard("beta", { title: "Beta", content: "<p>beta</p>" }),
      ],
    });

    const batchRes = await call(base, "/v1/cards?ids=beta,alpha,missing,beta");
    expect(batchRes.status).toBe(200);
    const batch = await bodyAs<{ items: Array<{ id: string; truncated: boolean }>; missing: Array<string> }>(batchRes);
    expect(batch.items.map((c) => c.id)).toEqual(["beta", "alpha"]);
    expect(batch.items[1]?.truncated).toBe(true);
    expect(batch.missing).toEqual(["missing"]);

    const rawProjected = await bodyAs<{ items: Array<Record<string, unknown>>; missing: Array<string> }>(
      await call(base, "/v1/cards?ids=alpha&raw=1&fields=id,truncated,totalBytes"),
    );
    expect(rawProjected.items).toEqual([{ id: "alpha", truncated: false, totalBytes: 9000 }]);

    const ndjsonRes = await call(base, "/v1/cards?ids=alpha,beta&fields=id,title&format=ndjson");
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    const lines = (await ndjsonRes.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { id: "alpha", title: "Alpha" },
      { id: "beta", title: "Beta" },
    ]);

    const noIds = await call(base, "/v1/cards");
    expect(noIds.status).toBe(400);
    expect(await bodyAs<ErrorBody>(noIds)).toMatchObject({
      error: {
        message: "ids must contain between 1 and 50 card ids",
        issues: [{ path: "ids", message: "expected 1..50 card ids" }],
      },
    });
    const badId = await call(base, "/v1/cards?ids=INVALID!ID");
    expect(badId.status).toBe(400);
    expect(await bodyAs<ErrorBody>(badId)).toMatchObject({
      error: {
        message: "invalid card id 'INVALID!ID'",
        issues: [{ path: "ids", message: "invalid card id 'INVALID!ID'" }],
      },
    });
    const exact50 = Array.from({ length: 50 }, (_, i) => `c${i}`).join(",");
    expect((await call(base, `/v1/cards?ids=${exact50}`)).status).toBe(200);
    const tooMany = Array.from({ length: 51 }, (_, i) => `c${i}`).join(",");
    expect((await call(base, `/v1/cards?ids=${tooMany}`)).status).toBe(400);

    const forcedJson = await call(base, "/v1/cards?ids=alpha&format=json", {
      headers: { accept: "application/x-ndjson" },
    });
    expect(forcedJson.status).toBe(200);
    expect(forcedJson.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  it("supports opt-in ?fields= projection without altering default responses", async () => {
    const { base } = await harness({ cards: [makeCard("hero", { title: "Hero" })] });

    const boardProj = await bodyAs<Record<string, unknown>>(await call(base, "/v1/board?fields=seq,palette"));
    expect(Object.keys(boardProj).sort()).toEqual(["palette", "seq"]);

    const cardRes = await call(base, "/v1/cards/hero?fields=id,title,rev");
    expect(cardRes.status).toBe(200);
    expect(cardRes.headers.get("x-desk-base-version")).toBeTruthy();
    expect(await bodyAs<Record<string, unknown>>(cardRes)).toEqual({ id: "hero", title: "Hero", rev: 1 });

    const wsProj = await bodyAs<Record<string, unknown>>(await call(base, "/v1/workspace?fields=palette"));
    expect(Object.keys(wsProj)).toEqual(["palette"]);

    const badFields = await call(base, "/v1/cards/hero?fields=bogus");
    expect(badFields.status).toBe(400);
    expect(await bodyAs<ErrorBody>(badFields)).toMatchObject({
      error: { message: "unknown field(s): bogus", issues: [{ path: "fields", message: "unknown field(s): bogus" }] },
    });
    expect((await call(base, "/v1/board?fields=")).status).toBe(400);
  });

  it("pages tied marks after a deletion even when the first mark changes between requests", async () => {
    const card = makeCard("hero");
    const target = { cardId: card.id, x: 0, y: 0, w: 10, h: 10 };
    const { base } = await harness({
      cards: [card],
      marks: [makeMark("m10", { seq: 2, target }), makeMark("m2", { seq: 3, target })],
    });
    await call(base, "/v1/cards/hero", { method: "DELETE" });
    const page = async (cursor: string) =>
      bodyAs<{ nextCursor: string | null }>(await call(base, `/v1/marks?limit=1&fields=id,seq&cursor=${cursor}`));
    const first = await page("");
    expect(first).toEqual({ items: [{ id: "m2", seq: 4 }], nextSeq: 3, nextCursor: expect.any(String) });
    expect(await page(first.nextCursor!)).toEqual({ items: [{ id: "m10", seq: 4 }], nextSeq: 4, nextCursor: null });
    await call(base, "/v1/marks/m2", { method: "PATCH", json: { text: "new" } });
    const second = await page(first.nextCursor!);
    expect(second).toEqual({ items: [{ id: "m10", seq: 4 }], nextSeq: 4, nextCursor: expect.any(String) });
    expect(await page(second.nextCursor!)).toEqual({ items: [{ id: "m2", seq: 5 }], nextSeq: 5, nextCursor: null });
  });

  it("supports opt-in keyset cursors and NDJSON across feed, marks, trace, and histories", async () => {
    const { base } = await harness({
      cards: [
        makeCard("c1", { title: "One", updatedAt: "2026-01-01T00:00:00.000Z" }),
        makeCard("c2", { title: "Two", updatedAt: "2026-01-02T00:00:00.000Z" }),
        makeCard("c3", { title: "Three", updatedAt: "2026-01-03T00:00:00.000Z" }),
      ],
    });
    for (const i of [1, 2, 3]) {
      await call(base, "/v1/marks", {
        method: "POST",
        json: { text: `mark ${i}`, anchor: { x: i * 10, y: 10 }, idempotencyKey: `mk-${i}` },
      });
    }
    await call(base, "/v1/trace", {
      method: "POST",
      json: {
        steps: [
          { kind: "prompt", title: "t1" },
          { kind: "message", title: "t2" },
          { kind: "tool", title: "t3" },
        ],
      },
    });

    const defaultFeed = await bodyAs<Record<string, unknown>>(await call(base, "/v1/feed?limit=2"));
    expect("nextCursor" in defaultFeed).toBe(false);
    const f1 = await bodyAs<{ items: Array<{ cardId: string }>; nextCursor: string | null }>(
      await call(base, "/v1/feed?limit=2&cursor=&fields=cardId"),
    );
    expect(f1.items).toEqual([{ cardId: "c3" }, { cardId: "c2" }]);
    expect(f1.nextCursor).not.toBeNull();
    const f2 = await bodyAs<{ items: Array<{ cardId: string }>; nextCursor: string | null }>(
      await call(base, `/v1/feed?limit=2&cursor=${f1.nextCursor}&fields=cardId`),
    );
    expect(f2.items).toEqual([{ cardId: "c1" }]);
    expect(f2.nextCursor).toBeNull();
    expect((await call(base, "/v1/feed?cursor=not-valid")).status).toBe(400);

    const m1 = await bodyAs<{ items: Array<Record<string, unknown>>; nextCursor: string | null }>(
      await call(base, "/v1/marks?limit=2&cursor=&fields=text"),
    );
    expect(m1.items).toHaveLength(2);
    expect(Object.keys(m1.items[0]!)).toEqual(["text"]);
    expect(m1.nextCursor).not.toBeNull();
    const m2 = await bodyAs<{ items: Array<{ text: string }>; nextCursor: string | null }>(
      await call(base, `/v1/marks?limit=2&cursor=${m1.nextCursor}&fields=text`),
    );
    expect(m2.items).toHaveLength(1);
    expect(m2.nextCursor).toBeNull();
    const badMarkCursor = await call(base, "/v1/marks?cursor=bad!");
    expect(badMarkCursor.status).toBe(400);
    expect(await bodyAs<ErrorBody>(badMarkCursor)).toMatchObject({
      error: { message: "invalid pagination cursor", issues: [{ path: "cursor", message: "invalid cursor token" }] },
    });

    const marksNdjson = await call(base, "/v1/marks?fields=text", {
      headers: { accept: "application/x-ndjson" },
    });
    expect(marksNdjson.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect((await marksNdjson.text()).trim().split("\n")).toHaveLength(3);

    const feedNdjson = await call(base, "/v1/feed?format=ndjson&fields=cardId");
    expect(feedNdjson.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(
      (await feedNdjson.text())
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l)),
    ).toEqual([{ cardId: "c3" }, { cardId: "c2" }, { cardId: "c1" }]);

    const t1 = await bodyAs<{ steps: Array<{ title: string }>; nextCursor: string | null }>(
      await call(base, "/v1/trace?limit=2&cursor=&fields=title"),
    );
    expect(t1.steps).toEqual([{ title: "t2" }, { title: "t3" }]);
    expect(t1.nextCursor).not.toBeNull();
    const t2 = await bodyAs<{ steps: Array<{ title: string }>; nextCursor: string | null }>(
      await call(base, `/v1/trace?limit=2&cursor=${t1.nextCursor}&fields=title`),
    );
    expect(t2.steps).toEqual([{ title: "t1" }]);
    expect(t2.nextCursor).toBeNull();
    const badTraceCursor = await call(base, "/v1/trace?cursor=bad!");
    expect(badTraceCursor.status).toBe(400);
    expect(await bodyAs<ErrorBody>(badTraceCursor)).toMatchObject({
      error: { message: "invalid pagination cursor", issues: [{ path: "cursor", message: "invalid cursor token" }] },
    });

    const traceNdjson = await call(base, "/v1/trace?format=ndjson&fields=title");
    expect(traceNdjson.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(
      (await traceNdjson.text())
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l)),
    ).toEqual([{ title: "t1" }, { title: "t2" }, { title: "t3" }]);

    const badFmt = await call(base, "/v1/feed?format=xml");
    expect(badFmt.status).toBe(400);
    expect(await bodyAs<ErrorBody>(badFmt)).toMatchObject({
      error: {
        message: "unsupported format 'xml'; expected 'json' or 'ndjson'",
        issues: [{ path: "format", message: "expected 'json' or 'ndjson'" }],
      },
    });

    const put1 = await call(base, "/v1/cards/hist-card", {
      method: "PUT",
      headers: { "if-none-match": "*", "idempotency-key": "hc-1" },
      json: { kind: "md", content: "v1" },
    });
    const v1 = (await bodyAs<{ baseVersion: string }>(put1)).baseVersion;
    const h1 = await bodyAs<{ revisions: Array<{ rev: number }> }>(await call(base, "/v1/cards/hist-card/history"));
    expect(h1.revisions).toHaveLength(1);
    const h1Again = await bodyAs<{ revisions: Array<{ rev: number }> }>(
      await call(base, "/v1/cards/hist-card/history"),
    );
    expect(h1Again).toEqual(h1);

    await call(base, "/v1/cards/hist-card", {
      method: "PUT",
      headers: { "if-match": v1, "idempotency-key": "hc-2" },
      json: { kind: "md", content: "v2" },
    });
    const h2 = await bodyAs<{ revisions: Array<{ rev: number }> }>(await call(base, "/v1/cards/hist-card/history"));
    expect(h2.revisions).toHaveLength(2);

    const cardHistNdjson = await call(base, "/v1/cards/hist-card/history?format=ndjson");
    expect(cardHistNdjson.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect((await cardHistNdjson.text()).trim().split("\n")).toHaveLength(2);

    const boardHistNdjson = await call(base, "/v1/board/history?format=ndjson");
    expect(boardHistNdjson.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect((await boardHistNdjson.text()).trim().split("\n").length).toBeGreaterThanOrEqual(2);
  });
});
