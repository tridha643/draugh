import { execFileSync } from "node:child_process";
import { request, Server } from "node:http";
import { EventEmitter, once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import postgres from "postgres";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, Readable } from "node:stream";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { recordingFetch as recordWebhooks, humanCaller, makeCard, makeEvent } from "../test/fakes.ts";
import { startDraugh } from "../test/http.ts";
import type { LaunchctlResult } from "./adapters/daemon/launchd.ts";
import { boardKey } from "./adapters/kyber/database.ts";
import { TOOL_LIST } from "./adapters/mcp/server.ts";
import { eventLog } from "./adapters/kyber/events.ts";
import { followReviews } from "./adapters/mcp/follow-reviews.ts";
import { DEFAULT_BOARD_ID, seedRegistry } from "./domain/workspace.ts";
import { baseVersionOf } from "./domain/board-ids.ts";
import { instanceContent } from "./domain/card-props.ts";
import { parseCliArgs } from "./cli/cli-args.ts";
import { shellQuote } from "./cli/trace-commands.ts";
import { startCli } from "./main.ts";

const LINT_FAILING_HTML = "<style>h1 { font-weight: 700; }</style><h1>Loud</h1>\n";

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

const tempDir = (): string => mkdtempSync(join(tmpdir(), "desk-main-"));

const makeCli = (extraEnv: Record<string, string> = {}) => {
  const root = tempDir();
  const env = {
    DESK_DATABASE_URL: process.env["DRAUGH_TEST_DATABASE_URL"]!,
    DESK_BOARD_DIR: join(root, "board"),
    ...extraEnv,
  };
  const run = async (argv: ReadonlyArray<string>, overrides: Parameters<typeof startCli>[1] = {}): Promise<Run> => {
    const out: Array<string> = [];
    const err: Array<string> = [];
    const code = await startCli(argv, {
      env,
      home: root,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      ...overrides,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const file = (name: string, text: string): string => {
    const path = join(root, name);
    writeFileSync(path, text);
    return path;
  };
  return { root, env, run, file };
};

const transcriptLine = (role: string, content: unknown): string =>
  JSON.stringify({ type: role, timestamp: "2026-01-01T00:00:00.000Z", message: { role, content } });

const TRANSCRIPT = `${transcriptLine("user", "plan it")}\n${transcriptLine("assistant", "Done.")}\n`;

interface Sent {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: HeadersInit | undefined;
  readonly body: { readonly steps: ReadonlyArray<{ readonly title: string }>; readonly source: string };
}

const recordingFetch = (reply: () => Response = () => Response.json({ added: 2, count: 2 })) => {
  const sent: Array<Sent> = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: String(input),
      method: init?.method,
      headers: init?.headers,
      body: JSON.parse(String(init?.body)),
    });
    return reply();
  };
  return { sent, fetchImpl };
};

// why: 100 ports per process below the kernel's own range, so parallel test runs never race for one.
const FIRST_PORT = 10_000 + (process.pid % 200) * 100;
let portsTried = 0;

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const port = FIRST_PORT + (portsTried++ % 100);
    const probe = createServer();
    probe.once("error", () => done(freePort()));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(port)));
  });

describe("main parseCliArgs", () => {
  it("keeps boolean flags valueless, gives value flags the next token, and maps -m to message", () => {
    const cli = parseCliArgs(["--", "m-0001", "--json", "fix", "--commit", "abc1234", "-m", "msg", "--compact", "123"]);
    expect(cli.pos).toEqual(["m-0001", "fix", "123"]);
    expect([...cli.booleans]).toEqual(["json", "compact"]);
    const flags = parseCliArgs(["--json", "--marks", "--open", "--raw", "--compact", "7"]);
    expect([...flags.booleans]).toEqual(["json", "marks", "open", "raw", "compact"]);
    expect(flags.pos).toEqual(["7"]);
    expect(Object.fromEntries(cli.values)).toEqual({ commit: "abc1234", message: "msg" });
  });

  it("records a trailing value flag with an empty value", () => {
    expect(parseCliArgs(["--since"]).values.get("since")).toBe("");
  });

  it("treats every boolean flag as valueless", () => {
    const flags = ["json", "open", "raw", "hook", "user", "shared", "dry-run"];
    const cli = parseCliArgs(flags.flatMap((flag) => [`--${flag}`, `after-${flag}`]));
    expect([...cli.booleans]).toEqual(flags);
    expect(cli.pos).toEqual(flags.map((flag) => `after-${flag}`));
    expect(cli.values.size).toBe(0);
  });
});

describe("main startCli", () => {
  it("runs the command line when executed as a program", () => {
    const usage = execFileSync(process.execPath, [join(import.meta.dirname, "main.ts"), "help"], { encoding: "utf8" });
    expect(usage).toContain("Usage: draugh <command>");
  });

  it("prints usage for help (exit 0) and for unknown commands (exit 1)", async () => {
    const cli = makeCli();
    const help = await cli.run([]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("Usage: draugh <command>");
    for (const flag of ["--help", "-h"]) expect(await cli.run([flag])).toEqual(help);
    const unknown = await cli.run(["frobnicate"]);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("watch [--since seq] [--compact|--marks]");
    expect(unknown.out).toContain("setup [--url <draugh-url>]");
  });

  it("migrates even settled boards once and fails closed without the specified database", async () => {
    const cli = makeCli();
    const dir = join(cli.env.DESK_BOARD_DIR, "boards", "older");
    mkdirSync(dir, { recursive: true });
    const registry = seedRegistry("2026-01-01T00:00:00Z");
    const older = { ...registry.boards[0], id: "older", settled: true };
    writeFileSync(
      join(cli.env.DESK_BOARD_DIR, "workspace.json"),
      JSON.stringify({ ...registry, boards: [...registry.boards, older] }),
    );
    const expected = {
      boards: [
        { id: "main", cardCount: 0 },
        { id: "older", cardCount: 0 },
      ],
    };
    expect(JSON.parse((await cli.run(["migrate"])).out)).toEqual(expected);
    writeFileSync(join(dir, "board.json"), "broken legacy file");
    expect(JSON.parse((await cli.run(["migrate"])).out)).toEqual(expected);
    const offline = await makeCli({ DESK_DATABASE_URL: "postgres://127.0.0.1:1/offline" }).run(["migrate"]);
    expect(offline.code).toBe(1);
    expect(offline.err).toContain("Check DESK_DATABASE_URL");
  });

  it("closes Postgres clients after both migration and initialization failure", async () => {
    const url = new URL(process.env["DRAUGH_TEST_DATABASE_URL"]!);
    const observer = postgres(url.href);
    const name = randomUUID();
    url.searchParams.set("application_name", name);
    const sessions = () => observer`select pid from pg_stat_activity where application_name=${name}`;
    // why: Postgres drops a session shortly after its client disconnects.
    const expectNoSessions = () => vi.waitFor(async () => expect(await sessions()).toHaveLength(0));
    try {
      expect((await makeCli({ DESK_DATABASE_URL: url.href }).run(["migrate"])).code).toBe(0);
      await expectNoSessions();
      const watcher = makeCli({ DESK_DATABASE_URL: url.href });
      expect((await watcher.run(["test"])).code).toBe(0);
      await Effect.runPromise(eventLog(observer, watcher.env.DESK_BOARD_DIR).append(makeEvent(2)));
      const stop = new AbortController();
      expect(
        (
          await watcher.run(["watch", "--since", "0"], {
            signal: stop.signal,
            log: () => stop.abort(),
          })
        ).code,
      ).toBe(0);
      await expectNoSessions();
      url.searchParams.set("options", "-c default_transaction_read_only=on");
      expect((await makeCli({ DESK_DATABASE_URL: url.href }).run(["migrate"])).code).toBe(1);
      await expectNoSessions();
    } finally {
      await observer.end();
    }
  });

  it("test creates the welcome card once and board summarizes it", async () => {
    const cli = makeCli();
    const first = await cli.run(["test"]);
    expect(first.code).toBe(0);
    expect(JSON.parse(first.out)).toMatchObject({ id: "welcome", kind: "html", rev: 1 });
    expect(JSON.parse((await cli.run(["test"])).out)).toMatchObject({ id: "welcome", rev: 1 });

    const summary = await cli.run(["board"]);
    expect(summary.out).toMatch(/^head [0-9a-f]{40} · seq 1 · palette night$/m);
    expect(summary.out).toContain("cards (1)\n  welcome  html  v1  Welcome\nopen marks (0)");
    const json = JSON.parse((await cli.run(["board", "--json"])).out);
    expect(json.cards.map((card: { id: string }) => card.id)).toEqual(["welcome"]);
    expect(json.cards[0]).not.toHaveProperty("content");
  });

  it("guide prints the design guide markdown", async () => {
    const res = await makeCli().run(["guide"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("# draugh — design guide for agents");
  });

  it("put creates then overwrites a card, inferring kind from the extension, and read prints the base version", async () => {
    const cli = makeCli();
    const created = await cli.run(["put", "notes", cli.file("notes.md", "# v1\n"), "-m", "first draft"]);
    expect(created.code).toBe(0);
    expect(JSON.parse(created.out)).toMatchObject({ id: "notes", kind: "md", rev: 1 });

    const updated = await cli.run(["put", "notes", cli.file("notes.md", "# v2\n"), "--key", "k-2"]);
    const view = JSON.parse(updated.out);
    expect(view).toMatchObject({ rev: 2 });

    const read = await cli.run(["read", "notes"]);
    expect(read.out).toBe(`X-Desk-Base-Version: ${view.baseVersion}\n# v2\n`);
  });

  it("put honours --kind and reports a stale --base as a conflict envelope", async () => {
    const cli = makeCli();
    const path = cli.file("snippet.txt", "plain");
    expect(JSON.parse((await cli.run(["put", "snip", path, "--kind", "diff"])).out)).toMatchObject({ kind: "diff" });
    const stale = await cli.run(["put", "snip", path, "--base", `sha256:${"0".repeat(64)}`]);
    expect(stale.code).toBe(1);
    expect(JSON.parse(stale.err)).toMatchObject({ error: { code: "conflict" } });
  });

  it("put commits off-system HTML for the local human CLI caller without the agent lint gate", async () => {
    const cli = makeCli();
    const res = await cli.run(["put", "loud", cli.file("loud.html", LINT_FAILING_HTML)]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toMatchObject({ id: "loud", kind: "html", rev: 1 });
  });

  it("rejects bad ids, missing files, and unknown cards with an exit code of 1", async () => {
    const cli = makeCli();
    const results: Array<Run> = [];
    for (const argv of [["read"], ["read", "Not An Id!"], ["put", "notes"], ["ack", "nope"], ["ack"]]) {
      results.push(await cli.run(argv));
    }
    expect(results.map((r) => r.code)).toEqual([1, 1, 1, 1, 1]);
    expect(results[0]?.err).toContain("Not a valid card id: (missing)");
    expect(results[2]?.err).toContain("Usage: draugh put <card-id> <file|-> [-m msg]");
    expect(results[4]?.err).toContain("Not a valid mark id: (missing)");
    const missing = await cli.run(["read", "ghost"]);
    expect(JSON.parse(missing.err)).toMatchObject({ error: { code: "not_found" } });
  });

  it("read truncates long cards unless --raw", async () => {
    const cli = makeCli();
    const body = "x".repeat(9_000);
    await cli.run(["put", "long", cli.file("long.md", body)]);
    const capped = await cli.run(["read", "long"]);
    expect(capped.out).toContain("(truncated at 8000 of 9000 bytes; pass --raw)");
    const raw = await cli.run(["read", "long", "--raw"]);
    expect(raw.out.endsWith(`\n${body}`)).toBe(true);
  });
});

describe("main daemon", () => {
  const launchd = () => {
    const calls: Array<string> = [];
    const homeDir = tempDir();
    const execLaunchctl = (args: ReadonlyArray<string>): LaunchctlResult => {
      calls.push(args.join(" "));
      return { ok: true, output: "" };
    };
    return { calls, homeDir, runtime: { homeDir, uid: 501, nodeBin: "/opt/node/bin/node", execLaunchctl } };
  };

  it("dispatches install, status, restart, and uninstall to launchd", async () => {
    const cli = makeCli({ DRAUGH_RELAY_DIR: "/tmp/relay" });
    const fake = launchd();
    const plist = join(fake.homeDir, "Library/LaunchAgents/com.desk.daemon.plist");

    const install = await cli.run(["daemon", "install", "--host", "100.100.1.2", "--port", "5050"], {
      launchd: fake.runtime,
    });
    expect(install).toMatchObject({ code: 0, out: `Installed com.desk.daemon -> ${plist}` });
    const xml = readFileSync(plist, "utf8");
    expect(xml).toContain("<string>100.100.1.2</string>");
    expect(xml).toContain("<string>5050</string>");
    expect(xml).toContain("<string>4243</string>");
    expect(xml).toContain("<key>DRAUGH_RELAY_DIR</key>\n    <string>/tmp/relay</string>");

    expect((await cli.run(["daemon", "status"], { launchd: fake.runtime })).out).toContain("Status: loaded");
    expect((await cli.run(["daemon", "restart"], { launchd: fake.runtime })).out).toBe("Restarted com.desk.daemon");
    expect((await cli.run(["daemon", "uninstall"], { launchd: fake.runtime })).out).toBe(
      `Unloaded and removed ${plist}`,
    );
    expect(existsSync(plist)).toBe(false);
    expect(fake.calls).toEqual([
      "bootout gui/501/com.desk.daemon",
      "bootstrap gui/501 " + plist,
      "print gui/501/com.desk.daemon",
      "kickstart -k gui/501/com.desk.daemon",
      "bootout gui/501/com.desk.daemon",
    ]);
  });

  it("rejects an unknown daemon subcommand", async () => {
    const res = await makeCli().run(["daemon", "reboot"], { launchd: launchd().runtime });
    expect(res.code).toBe(1);
    expect(res.err).toContain("Usage: draugh daemon install|status|restart|uninstall");
  });
});

const rpc = async (cli: ReturnType<typeof makeCli>, request: object, command = "mcp") => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const answer = once(stdout, "data", { signal: AbortSignal.timeout(1_000) });
  const running = cli.run([command], { stdin, stdout });
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, ...request })}\n`);
  const [line] = await answer.finally(() => stdin.end());
  expect((await running).code).toBe(0);
  return JSON.parse(String(line));
};

describe("main mcp", () => {
  it("answers newline-delimited JSON-RPC on stdio as the local agent until stdin ends", async () => {
    const cli = makeCli();
    await cli.run(["test"]);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const lines: Array<{ id: number; result: { structuredContent?: unknown; tools?: unknown } }> = [];
    const input = createInterface({ input: stdout });
    const signal = AbortSignal.timeout(1_000);
    input.on("line", (line) => lines.push(JSON.parse(line)));
    const running = cli.run(["mcp"], { stdin, stdout });
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "board_snapshot", arguments: {} } })}\n`,
    );
    try {
      while (lines.length < 2) await once(input, "line", { signal });
    } finally {
      stdin.end();
      input.close();
    }
    expect((await running).code).toBe(0);
    const byId = new Map(lines.map((line) => [line.id, line.result]));
    expect(byId.get(1)?.tools).toHaveLength(TOOL_LIST.length);
    expect(byId.get(2)?.structuredContent).toMatchObject({ cards: [expect.objectContaining({ id: "welcome" })] });
  });

  it("calls tools as an agent on stdio, never as the human", async () => {
    const cli = makeCli();
    await cli.run(["test"]);
    const reply = await rpc(cli, { method: "tools/call", params: { name: "get_identity", arguments: {} } });
    expect(reply.result.structuredContent).toMatchObject({ instance: "local@mcp", kind: "agent" });
  });
});

const fromServe = (socketPath: string, path: string, headers: Record<string, string>, body?: unknown) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        headers: { "x-forwarded-host": "desk.ts.net", "content-type": "application/json", ...headers },
        method: body ? "POST" : "GET",
        agent: false,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode!, text }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });

const enrollment = async (api: string, name: string, args: unknown) => {
  const response = await postJson(
    api + "/mcp/enroll",
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { result } = await response.json();
  const data = JSON.stringify(result.content);
  expect(data).not.toContain("enrollmentId");
  expect(data).not.toContain("token");
  return { ...result.structuredContent, ...result._meta };
};

describe("main serve, enrollment, ack, watch", () => {
  it("shares one Board and login across isolated exe.dev and Serve connections", async () => {
    const socket = join(tempDir(), "serve.sock");
    const root = tempDir();
    writeFileSync(join(root, "index.html"), "<head></head>");
    const cli = makeCli({
      DESK_PORT: String(await freePort()),
      DESK_SANDBOX_PORT: String(await freePort()),
      DESK_WEB_DIST_DIR: root,
      DESK_IDENTITIES: JSON.stringify([
        { instance: "owner@desk", exeDev: "tri@example.org", tailscale: "owner@github" },
      ]),
      DESK_TAILSCALE_SOCKET: socket,
      DESK_APPROVE_URL: "https://desk.ts.net",
    });
    const exe = { "x-exedev-email": "tri@example.org" };
    const ts = { "tailscale-user-login": "owner@github", origin: "https://desk.ts.net" };
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api }) => {
        const get = (path: string, headers: Record<string, string>) => fetch(api + path, { headers });
        const post = (path: string, body: unknown) =>
          fetch(api + path, {
            headers: { ...exe, "content-type": "application/json" },
            method: "POST",
            body: JSON.stringify(body),
          });
        for (const headers of [{}, ts, { "x-exedev-email": "owner@github" }])
          expect((await get("/v1/board", headers)).status).toBe(401);
        for (const headers of [{}, exe, { "tailscale-user-login": "tri@example.org" }])
          expect((await fromServe(socket, "/v1/board", headers)).status).toBe(401);
        expect(await (await get("/auth/me", exe)).json()).toMatchObject({
          instance: "owner@desk",
          provider: "exe.dev",
        });
        expect(JSON.parse((await fromServe(socket, "/auth/me", ts)).text)).toMatchObject({
          instance: "owner@desk",
          provider: "tailscale",
        });
        for (const path of ["/login", "/login?code=TEST", "/approve?code=TEST"]) {
          expect((await fromServe(socket, path, ts)).text).toContain("draugh-login");
          expect(await (await get(path, exe)).text()).toContain("draugh-login");
        }
        const named = await fromServe(socket, "/auth/grants", ts, { instance: "pi@vm", write: false });
        expect(named.status).toBe(201);
        const pi = { authorization: "Bearer " + JSON.parse(named.text).token };
        for (const identity of [
          await (await get("/auth/me", { ...exe, ...pi })).json(),
          JSON.parse((await fromServe(socket, "/auth/me", { ...ts, ...pi })).text),
        ])
          expect(identity).toEqual({ instance: "pi@vm", kind: "agent", scopes: ["read"], provider: "token" });
        expect((await post("/auth/revoke", { instance: "pi@vm" })).status).toBe(200);
        expect((await fromServe(socket, "/auth/me", pi)).status).toBe(401);
        const request = (label: string) => enrollment(api, "request_access", { name: "bot", label, host: label });
        const claim = (enrollmentId: string) => enrollment(api, "claim_access", { enrollmentId });
        const ticket = await request("one");
        expect(ticket.approveUrl).toBe(`https://desk.ts.net/login?code=${ticket.userCode}`);
        const denial = { userCode: ticket.userCode };
        expect((await fromServe(socket, "/auth/deny", { ...ts, origin: "https://wrong.org" }, denial)).status).toBe(
          403,
        );
        expect(JSON.parse((await fromServe(socket, "/auth/deny", ts, denial)).text)).toEqual({ denied: true });
        expect(await claim(ticket.enrollmentId)).toEqual({ status: "denied" });
        const next = await request("two");
        const { pending } = await (await get("/auth/pending", exe)).json();
        expect(next.approveUrl).toBe("https://desk.ts.net/login?code=" + pending[0].userCode);
        expect(JSON.stringify(pending)).not.toContain(next.enrollmentId);
        expect(pending[0].requestedScopes).toEqual(["read"]);
        expect(
          (await fromServe(socket, "/auth/approve", ts, { userCode: pending[0].userCode, scopes: ["read"] })).status,
        ).toBe(200);
        const { token } = await claim(next.enrollmentId);
        expect(await claim(next.enrollmentId)).toEqual({ status: "claimed" });
        const headers = { authorization: "Bearer " + token };
        const snapshot = {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "board_snapshot", arguments: {} },
        };
        expect(
          JSON.parse((await fromServe(socket, "/mcp", headers, snapshot)).text).result.structuredContent,
        ).toMatchObject({ cards: [] });
        const { boards } = await (await get("/v1/workspace", exe)).json();
        expect(boards[0].url).toBe("https://desk.ts.net/?board=main");
        const made = await post("/v1/boards", { projectId: "default", id: "two", name: "Two" });
        expect((await made.json()).url).toBe("https://desk.ts.net/?board=two");
        expect((await fromServe(socket, "/auth/pending", headers)).status).toBe(403);
        expect((await fromServe(socket, "/v1/board", headers)).status).toBe(200);
        expect((await post("/auth/revoke", { instance: "bot@two" })).status).toBe(200);
        expect((await fromServe(socket, "/auth/me", { ...headers, ...ts })).status).toBe(401);
        expect((await fromServe(socket, "/mcp", headers, snapshot)).status).toBe(401);
      },
    });
    expect(served.err).toBe("");
    expect(served.code).toBe(0);
    expect(existsSync(socket)).toBe(false);
  });
  it.each(["https://connector.example.com/return", "http://localhost:8787/callback"])(
    "offers public MCP OAuth discovery and exchanges a human-approved PKCE grant once to %s",
    async (redirect_uri) => {
      const port = await freePort();
      const remote = "http://127.0.0.1:" + port;
      const issuer = "https://desk.ts.net:8443";
      const resource = issuer + "/mcp";
      const cli = makeCli({
        DESK_PORT: String(await freePort()),
        DESK_SANDBOX_PORT: String(await freePort()),
        DESK_MCP_LISTEN: String(port),
        DESK_MCP_URL: resource,
        DESK_APPROVE_URL: "https://vm.exe.xyz",
        DESK_OAUTH_SECRET: randomUUID(),
        DESK_EXE_DEV_EMAILS: "owner@example.org",
      });
      const served = await cli.run(["serve"], {
        untilShutdown: async ({ api }) => {
          const post = (path: string, data: unknown, headers: Record<string, string> = {}) =>
            fetch(path, {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify(data),
            });
          const owner = { "x-exedev-email": "owner@example.org" };
          const identify = {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_identity", arguments: {} },
          };
          const missing = await post(remote + "/mcp", identify);
          expect(missing.status).toBe(401);
          expect(missing.headers.get("www-authenticate")).toBe(
            'Bearer resource_metadata="' + issuer + '/.well-known/oauth-protected-resource/mcp"',
          );
          expect(await (await fetch(remote + "/.well-known/oauth-protected-resource/mcp")).json()).toMatchObject({
            resource,
            authorization_servers: [issuer],
          });
          expect(await (await fetch(remote + "/.well-known/oauth-authorization-server")).json()).toMatchObject({
            issuer,
            code_challenge_methods_supported: ["S256"],
            registration_endpoint: issuer + "/oauth/register",
          });
          const register = (uri: string) =>
            post(remote + "/oauth/register", {
              client_name: "Grok Bot",
              redirect_uris: [uri],
              token_endpoint_auth_method: "none",
            });
          for (const bad of [
            "http://example.org",
            "http://127.0.0.1.example.org/cb",
            "http://localhost.example.com:8787/callback",
            "http://localhost@example.org/cb",
            "http://user@localhost:8787/callback",
            "javascript:alert(1)",
            redirect_uri + "#other",
            "https://fake@elsewhere.org/",
            "https://other.org/?code=override",
          ])
            expect((await register(bad)).status).toBe(400);
          const registration = await register(redirect_uri);
          expect(registration.status).toBe(201);
          const { client_id } = await registration.json();
          const verifier = "v".repeat(48);
          const query = {
            client_id,
            redirect_uri,
            resource,
            state: "state&x=y",
            name: "research",
            scope: "read write",
            response_type: "code",
            code_challenge_method: "S256",
            code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          };
          const authorize = (override = {}) =>
            fetch(remote + "/oauth/authorize?" + new URLSearchParams({ ...query, ...override }), {
              redirect: "manual",
            });
          for (const change of [
            { client_id: client_id + "x" },
            { redirect_uri: redirect_uri + "2" },
            { resource: issuer + "/agent" },
            { scope: "read admin" },
            { code_challenge_method: "plain" },
          ])
            expect((await authorize(change)).status).toBe(400);
          for (const [local, status] of [
            ["http://127.0.0.1:4100/cb", 302],
            ["http://[::1]:9/cb", 302],
            ["http://localhost:8787/callback", 400],
          ] as const) {
            const { client_id } = await (await register(local)).json();
            const moved = new URL(local);
            moved.port = "5200";
            expect((await authorize({ client_id, redirect_uri: moved.href })).status).toBe(status);
            for (const other of [local + "2", "https://example.org/cb", "not a url"])
              expect((await authorize({ client_id, redirect_uri: other })).status).toBe(400);
          }
          const start = await authorize();
          const location = new URL(start.headers.get("location")!);
          expect(location.origin + location.pathname).toBe("https://vm.exe.xyz/login");
          const request = location.searchParams.get("oauth")!;
          const decision = { request, action: "approve", instance: "grok@research", scopes: ["read"] };
          const decide = (changes = {}) => post(api + "/auth/oauth", { ...decision, ...changes }, owner);
          expect((await post(remote + "/auth/oauth", decision, owner)).status).toBe(404);
          expect((await post(remote + "/mcp/enroll", identify)).status).toBe(404);
          expect((await post(api + "/auth/oauth", decision)).status).toBe(401);
          expect(
            (await post(api + "/auth/oauth", decision, { ...owner, origin: "https://attacker.example" })).status,
          ).toBe(403);
          expect((await decide({ request: request + "x" })).status).toBe(400);
          expect((await decide({ scopes: ["read", "edit"] })).status).toBe(400);
          const preview = await (await decide({ action: "review" })).json();
          expect(preview).toEqual({
            name: "Grok Bot",
            label: "research",
            redirect: redirect_uri,
            scopes: ["read", "write"],
          });
          const denied = new URL((await (await decide({ action: "deny" })).json()).redirect);
          expect(denied.searchParams.get("error")).toBe("access_denied");
          expect(denied.searchParams.has("code")).toBe(false);
          expect(await (await fetch(api + "/auth/grants", { headers: owner })).json()).toEqual({ grants: [] });
          const fresh = new URL((await authorize()).headers.get("location")!).searchParams.get("oauth");
          const answer = await decide({ request: fresh });
          expect(answer.status).toBe(200);
          const callback = new URL((await answer.json()).redirect);
          expect(callback.searchParams.get("state")).toBe(query.state);
          expect(callback.origin + callback.pathname).toBe(redirect_uri);
          expect(callback.href).not.toContain("drg_");
          const code = callback.searchParams.get("code")!;
          const exchange = (extra = {}) =>
            fetch(remote + "/oauth/token", {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({
                grant_type: "authorization_code",
                client_id,
                redirect_uri,
                code,
                code_verifier: verifier,
                resource,
                ...extra,
              }),
            });
          for (const change of [
            { code_verifier: "w".repeat(48) },
            { code_verifier: "x" },
            { code: code + "-" },
            { client_id: "bad" },
            { redirect_uri: redirect_uri + "/other" },
            { resource: issuer + "/agent" },
          ])
            expect((await exchange(change)).status).toBe(400);
          const results = await Promise.all([exchange(), exchange()]);
          expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
          const success = results.find((r) => r.ok)!;
          expect(success.headers.get("cache-control")).toContain("no-store");
          const token = await success.json();
          expect(token).toMatchObject({ scope: "read", token_type: "Bearer" });
          const headers = { authorization: "Bearer " + token.access_token };
          expect((await (await post(remote + "/mcp", identify, headers)).json()).result.structuredContent).toEqual({
            instance: decision.instance,
            kind: "agent",
            scopes: ["read"],
          });
          expect((await fetch(remote + "/agent/v1/board", { headers })).status).toBe(401);
          expect((await fetch(api + "/v1/board", { headers })).status).toBe(401);
          expect((await post(api + "/auth/revoke", { instance: decision.instance }, owner)).status).toBe(200);
          expect((await post(remote + "/mcp", identify, headers)).status).toBe(401);
          expect((await exchange()).status).toBe(400);
        },
      });
      expect(served.code).toBe(0);
    },
  );

  it("starts OAuth only with an approval address, a remote listener and a strong secret", async () => {
    const ports = async () => ({ DESK_PORT: String(await freePort()), DESK_SANDBOX_PORT: String(await freePort()) });
    const good = {
      DESK_MCP_LISTEN: String(await freePort()),
      DESK_MCP_URL: "https://m.test/mcp",
      DESK_APPROVE_URL: "https://app.test",
      DESK_OAUTH_SECRET: "s".repeat(32),
    };
    const serve = async (change: Record<string, string>) =>
      makeCli({ ...(await ports()), ...good, ...change }).run(["serve"], { untilShutdown: async () => undefined });
    expect((await serve({})).code).toBe(0);
    for (const change of [
      { DESK_OAUTH_SECRET: "s".repeat(31) },
      { DESK_APPROVE_URL: undefined },
      { DESK_MCP_LISTEN: undefined, DESK_MCP_URL: undefined },
    ]) {
      const { code, err } = await serve(change as never);
      expect(code).toBe(1);
      expect(err).toContain("MCP OAuth needs DESK_APPROVE_URL, a remote listener and a strong DESK_OAUTH_SECRET");
    }
  });

  it("asks for a login only where a proxy supplies one", async () => {
    const webDist = tempDir();
    writeFileSync(join(webDist, "index.html"), "<head></head>");
    const page = async (env: Record<string, string>) => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const cli = makeCli({
          DESK_PORT: String(await freePort()),
          DESK_SANDBOX_PORT: String(await freePort()),
          DESK_WEB_DIST_DIR: webDist,
          ...env,
        });
        let html = "";
        const { err } = await cli.run(["serve"], {
          untilShutdown: async ({ api }) => {
            html = await (await fetch(`${api}/`)).text();
          },
        });
        if (err.includes("EADDRINUSE") && attempt < 4) continue;
        expect(err).toBe("");
        return html.includes("draugh-login");
      }
      throw new Error("unreachable");
    };
    expect(await page({})).toBe(false);
    expect(await page({ DESK_EXE_DEV_EMAILS: "owner@example.org" })).toBe(true);
    expect(await page({ DESK_TAILSCALE_SERVE: "1" })).toBe(true);
    expect(await page({ DESK_TAILSCALE_LOGINS: "owner@example.org" })).toBe(true);
    expect(await page({ DESK_EXE_DEV_EMAILS: "owner@example.org", DESK_PUBLIC_READ: "board" })).toBe(false);
  });

  it("binds a TCP remote MCP listener strictly to loopback", async () => {
    const mcpPort = await freePort();
    const cli = makeCli({
      DESK_PORT: String(await freePort()),
      DESK_SANDBOX_PORT: String(await freePort()),
      DESK_MCP_LISTEN: String(mcpPort),
      DESK_MCP_URL: "https://desk.ts.net:8443/mcp",
    });
    const spy = vi.spyOn(Server.prototype, "listen");
    try {
      const { code, err } = await cli.run(["serve"], {
        untilShutdown: async () => {
          expect(
            spy.mock.calls.some((args: ReadonlyArray<unknown>) => args[0] === mcpPort && args[1] === "127.0.0.1"),
          ).toBe(true);
        },
      });
      expect(code).toBe(0);
      expect(err).toBe("");
    } finally {
      spy.mockRestore();
    }
  });

  it("serves only approved agent routes on the dedicated socket and checks grants on every call", async () => {
    const socket = join(tempDir(), "mcp.sock");
    const mcpUrl = "https://desk.ts.net:8443/mcp";
    const cli = makeCli({
      DESK_PORT: String(await freePort()),
      DESK_SANDBOX_PORT: String(await freePort()),
      DESK_MCP_LISTEN: socket,
      DESK_MCP_URL: mcpUrl,
      DESK_EXE_DEV_EMAILS: "owner@example.org",
    });
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api }) => {
        const owner = { "x-exedev-email": "owner@example.org", "content-type": "application/json" };
        const auth = async (path: string, data?: unknown) => {
          const res = await fetch(api + "/auth/" + path, {
            headers: owner,
            method: data ? "POST" : "GET",
            body: JSON.stringify(data),
          });
          expect(res.ok).toBe(true);
          return res.json();
        };
        expect(await auth("me")).toMatchObject({ mcpUrl });
        const req = { instance: "instinct@phone", remoteMcp: true, apiOnly: true };
        const claimed = await auth("grants", req);
        expect(await auth("pending")).toEqual({ pending: [] });
        expect(JSON.stringify(await auth("grants"))).not.toContain(claimed.token);
        expect((await fromServe(socket, "/agent/auth/connect", {}, {})).status).toBe(404);
        expect((await fromServe(socket, "/mcp/enroll", {}, {})).status).toBe(404);
        const agent = { authorization: "Bearer " + claimed.token };
        expect(JSON.parse((await fromServe(socket, "/agent/auth/me", agent)).text)).toMatchObject({
          instance: req.instance,
          scopes: ["read"],
        });
        expect((await fromServe(socket, "/agent/v1/board", agent)).status).toBe(200);
        expect((await fromServe(socket, "/agent/v1/board", owner)).status).toBe(401);
        expect((await fromServe(socket, "/agent/v1/board", { cookie: "draugh_key=" + claimed.token })).status).toBe(
          401,
        );
        expect((await fromServe(socket, "/agent/v1/board", { ...agent, origin: "https://wrong.example" })).status).toBe(
          403,
        );
        for (const path of [
          "/login",
          "/auth/grants",
          "/auth/pending",
          "/auth/enroll",
          "/v1/cards/id?png=1",
          "/v1/board?key=x",
          "/s/id",
        ])
          expect((await fromServe(socket, "/agent" + path, agent)).status).toBe(404);
        expect((await fromServe(socket, "/agent/auth/approve", agent, {})).status).toBe(404);
        expect((await fromServe(socket, "/mcp", agent, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(
          403,
        );
        expect(
          (
            await fetch(api + "/auth/grants", {
              method: "POST",
              headers: { ...owner, ...agent },
              body: JSON.stringify(req),
            })
          ).status,
        ).toBe(403);
        await auth("revoke", { instance: req.instance });
        expect((await fromServe(socket, "/agent/auth/me", agent)).status).toBe(401);
        const request = { instance: "pi@tablet", remoteMcp: true, write: false };
        const first = await auth("grants", request);
        const read = { authorization: "Bearer " + first.token };
        const second = await auth("grants", { ...request, instance: "codex@laptop" });
        const codex = { authorization: "Bearer " + second.token };
        const status = async (headers: Record<string, string>) =>
          (
            await fetch(api + "/auth/grants", {
              method: "POST",
              headers: { ...owner, ...headers },
              body: JSON.stringify(request),
            })
          ).status;
        expect(await status({})).toBe(409);
        expect(await status(read)).toBe(403);
        expect(await (await fetch(api + "/auth/me", { headers: { ...owner, ...codex } })).json()).toEqual({
          kind: "agent",
          instance: "codex@laptop",
          provider: "token",
          scopes: ["read"],
        });
        const rpc = (headers: Record<string, string>, method = "tools/list", params = {}) =>
          fromServe(socket, "/mcp", headers, { jsonrpc: "2.0", id: 1, method, params });
        for (const path of ["/", "/login", "/auth/enroll", "/auth/me", "/s/test", "/v1/board", "/mcp?key=test"])
          expect((await fromServe(socket, path, read, {})).status).toBe(404);
        expect((await fromServe(socket, "/mcp", read)).status).toBe(405);
        expect(
          (
            await rpc({
              ...owner,
              "tailscale-user-login": "owner@example.org",
              cookie: "draugh_key=" + read.authorization.slice(7),
            })
          ).status,
        ).toBe(401);
        expect((await rpc({ ...read, origin: "https://wrong.example" })).status).toBe(403);
        expect((await rpc({ ...read, origin: new URL(mcpUrl).origin })).status).toBe(200);
        const local = { authorization: "Bearer " + (await auth("grants", { instance: "other@tablet" })).token };
        expect((await rpc(local)).status).toBe(403);
        expect((await fromServe(socket, "/agent/v1/board", local)).status).toBe(403);
        expect(JSON.parse((await rpc(read, "initialize")).text).result.serverInfo.title).toBe("Draugh");
        expect(JSON.parse((await rpc(read)).text).result.tools.length).toBeGreaterThan(0);
        const call = async (headers: Record<string, string>, name: string, args = {}) =>
          JSON.parse((await rpc(headers, "tools/call", { name, arguments: args })).text).result;
        const grok = async (label: string, write: boolean) => {
          const { token } = await auth("grants", { instance: "grok@" + label, remoteMcp: true, write });
          return { authorization: "Bearer " + token };
        };
        const review = await grok("review", false);
        const author = await grok("author", true);
        const who = async (headers: Record<string, string>) =>
          JSON.parse(
            (
              await rpc(headers, "tools/call", {
                name: "get_identity",
                arguments: {},
                _meta: { "gen_ai.conversation.id": "same-conversation", instance: "other@bot" },
              })
            ).text,
          ).result.structuredContent;
        expect(await who(review)).toEqual({ kind: "agent", instance: "grok@review", scopes: ["read"] });
        expect(await who(author)).toEqual({ kind: "agent", instance: "grok@author", scopes: ["read", "write"] });
        const card = {
          id: "grok-card",
          kind: "md",
          title: "Test",
          content: "one",
          baseVersion: null,
          idempotencyKey: "new",
        };
        expect((await call(review, "write_card", card)).isError).toBe(true);
        expect((await call(author, "write_card", card)).isError).toBeUndefined();
        expect((await call(review, "card_history", { id: card.id })).structuredContent.revisions[0].author).toBe(
          "grok@author",
        );
        await auth("revoke", { instance: "grok@author" });
        expect((await rpc(author)).status).toBe(401);
        expect((await who(review)).instance).toBe("grok@review");
        expect((await call(read, "board_snapshot")).structuredContent.cards).toHaveLength(1);
        const board = { projectId: "default", name: "Test", id: "example" };
        expect((await call(read, "create_board", board)).isError).toBe(true);
        const replaced = await auth("grants", { ...request, replace: first.approvedAt, write: true });
        const write = { authorization: "Bearer " + replaced.token };
        expect((await rpc(read)).status).toBe(401);
        expect((await call(write, "create_board", board)).structuredContent).toMatchObject({ id: "example" });
        await call(write, "write_card", {
          id: "notes",
          kind: "md",
          content: "# Test",
          baseVersion: null,
          idempotencyKey: "test",
        });
        expect((await call(codex, "card_history", { id: "notes" })).structuredContent.revisions[0].author).toBe(
          "pi@tablet",
        );
        await auth("revoke", { instance: "pi@tablet" });
        expect((await rpc(write)).status).toBe(401);
        expect((await rpc(codex)).status).toBe(200);
        expect((await rpc(agent)).status).toBe(401);
      },
    });
    expect(served.err).toBe("");
    expect(served.code).toBe(0);
    expect(existsSync(socket)).toBe(false);
  });
  it("uses a Vault token directly over HTTP and distinguishes creating from editing", async () => {
    const port = await freePort();
    const base = "http://127.0.0.1:" + port + "/agent";
    const cli = makeCli({
      DESK_PORT: String(await freePort()),
      DESK_SANDBOX_PORT: String(await freePort()),
      DESK_MCP_LISTEN: String(port),
      DESK_MCP_URL: "https://demo.example.org/mcp",
    });
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api }) => {
        const post = async (name: string, body: unknown) => {
          const res = await fetch(api + "/auth/" + name, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          expect(res.ok).toBe(true);
          return res.json();
        };
        const instance = "instinct@phone";
        const grant = (permissions: object) =>
          post("grants", { instance, apiOnly: true, remoteMcp: true, ...permissions });
        const reader = await grant({});
        const send = (token: string, path: string, body?: unknown) =>
          fetch(base + path, {
            method: body ? "PUT" : "GET",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: JSON.stringify(body),
          });
        expect(await (await send(reader.token, "/auth/me")).json()).toMatchObject({ instance, scopes: ["read"] });
        for (const path of ["/v1/marks", "/v1/board"]) expect((await send(reader.token, path)).status).toBe(200);
        const put = (token: string, baseVersion: string | null) =>
          send(token, "/v1/cards/notes", {
            kind: "md",
            content: "# notes " + String(baseVersion),
            baseVersion,
            idempotencyKey: String(baseVersion),
          });
        expect((await put(reader.token, null)).status).toBe(403);
        const writer = await grant({ write: true, replace: reader.approvedAt });
        expect((await send(reader.token, "/auth/me")).status).toBe(401);
        const style = await send(writer.token, "/v1/cards/design-guide", {
          kind: "md",
          content: "Use short headings",
          baseVersion: null,
          idempotencyKey: "style",
        });
        expect(style.status).toBe(200);
        expect((await put(writer.token, null)).status).toBe(403);
        expect((await send(reader.token, "/guide")).status).toBe(401);
        const guide = await cli.run(["guide", "--url", base, "--token", writer.token]);
        expect(guide.out).toContain("> Use short headings");
        expect(guide.out).toContain("https://demo.example.org/agent");
        expect((await put(writer.token, null)).ok).toBe(true);
        const { baseVersion } = await (await send(writer.token, "/v1/cards/notes")).json();
        expect(baseVersion).toBeTruthy();
        expect((await put(writer.token, baseVersion)).status).toBe(403);
        const editor = await grant({ edit: true, replace: writer.approvedAt });
        expect((await put(editor.token, baseVersion)).status).toBe(403);
        expect((await send(editor.token, "/guide")).status).toBe(200);
        expect((await put(editor.token, null)).status).toBe(403);
        expect((await put(editor.token, baseVersion)).ok).toBe(true);
        await post("revoke", { instance });
        expect((await send(editor.token, "/auth/me")).status).toBe(401);
      },
    });
    expect(served.code).toBe(0);
  });

  it("delivers a completed Hex package once across offline and lost replies", async () => {
    const cli = makeCli({ DESK_PORT: String(await freePort()), DESK_SANDBOX_PORT: String(await freePort()) });
    const folder = cli.root;
    const dir = join(folder, "chart-note.hexannotation");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    );
    const url = "https://test.exe.xyz";
    const args = ["relay", "connect", "--url", url, "--folder", folder, "--board", "main", "--once"];
    expect((await cli.run(args.map((s) => (s === url ? "http://test.exe.xyz" : s)))).code).toBe(1);
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api }) => {
        const post = (path: string, body: unknown) =>
          fetch(api + path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
        const { token } = await (await post("/auth/grants", { instance: "hex@agent", write: false })).json();
        const abort = new AbortController();
        const arrivals = new EventEmitter();
        const arrived = once(arrivals, "review");
        const notices: string[] = [];
        const follower = followReviews(
          {
            baseUrl: api,
            boardId: DEFAULT_BOARD_ID,
            token,
            since: 0,
            fetchImpl: fetch,
            signal: abort.signal,
            reconnectMs: 5,
          },
          (notice) => {
            notices.push(notice);
            arrivals.emit("review");
          },
        );
        let offline = false;
        let lost = true;
        const requests: string[] = [];
        const run = () =>
          cli.run(args, {
            fetchImpl: async (input, init) => {
              expect(init?.redirect).toBe("error");
              expect(String(input)).toMatch(/^https:\/\/test\.exe\.xyz\//u);
              if (init?.body) {
                if (offline) throw new Error("offline");
                requests.push(String(init.body));
              }
              const res = await fetch(String(input).replace(url, api), init);
              if (init?.body && lost) {
                lost = false;
                throw new Error("lost reply");
              }
              return res;
            },
          });
        try {
          expect(await run()).toMatchObject({ code: 0 });
          mkdirSync(dir);
          const write = (title: string) =>
            writeFileSync(
              join(dir, "annotation.json"),
              JSON.stringify({
                formatVersion: 1,
                annotation: {
                  version: 1,
                  id: "chart-note",
                  createdAtMs: Date.now(),
                  durationMs: 3200,
                  target: {
                    mode: "window",
                    app: "Example",
                    windowTitle: title,
                    displayId: 1,
                    frame: { x: 0, y: 0, width: 400, height: 300, scale: 1 },
                  },
                  transcript: {
                    source: "hex",
                    text: "Move this",
                    segments: [{ t0: 400, t1: 1050, text: "Move this" }],
                  },
                  strokes: [{ t0: 600, t1: 790, fw: 400, fh: 300, pts: [1000, 2000, 0, 5000, 2000, 190] }],
                  marks: [
                    {
                      id: "m1",
                      strokes: [0],
                      t0: 600,
                      t1: 790,
                      boxNorm: [0.1, 0.2, 0.5, 0.2],
                      shape: "line",
                      description: "underline",
                      frame: "frames/frame-01.png",
                    },
                  ],
                  events: [],
                  keyframes: [
                    { index: 1, t: 790, reason: "mark", file: "frames/frame-01.png", event: "underline", markId: "m1" },
                  ],
                  contactSheet: "contact-sheet.png",
                  video: "recording.mp4",
                  audio: "audio.wav",
                },
              }),
            );
          writeFileSync(join(dir, "annotation.json"), "{");
          expect((await run()).err).toContain("manifest");
          write("Private · Draugh");
          expect((await run()).err).toContain("title");
          write("(1) Main · Draugh");
          writeFileSync(join(dir, "contact-sheet.png"), png.subarray(0, 16));
          expect((await run()).err).toContain("contact sheet");
          writeFileSync(join(dir, "contact-sheet.png"), png);
          offline = true;
          expect((await run()).err).toContain("offline");
          const snapshot = async () => (await fetch(api + "/v1/board")).json();
          expect((await snapshot()).cards).toHaveLength(0);
          offline = false;
          expect((await run()).err).toContain("lost reply");
          expect(await run()).toMatchObject({ code: 0 });
          cpSync(dir, join(folder, "copy.hexannotation"), { recursive: true });
          expect(await run()).toMatchObject({ code: 0 });
          expect(requests).toHaveLength(2);
          expect(requests[0]).toBe(requests[1]);
          expect(requests[0]).not.toMatch(/recording|windowTitle|audio.wav|frame-01/);
          await arrived;
          expect(notices[0]).toContain("Move this");
          const board = await snapshot();
          expect(board.cards).toHaveLength(1);
          const [card] = board.cards;
          expect(card.kind).toBe("image");
          expect(board.openMarks).toMatchObject([
            {
              id: "m1",
              text: "Move this\nFrame 1 · underline",
              submittedAt: expect.any(String),
              target: { cardId: card.id },
            },
          ]);
          const { content } = await (await fetch(api + "/v1/cards/" + card.id)).json();
          expect(Buffer.from(await (await fetch(api + JSON.parse(content).url)).arrayBuffer())).toEqual(png);
          const body = JSON.parse(requests[0]!);
          expect((await post("/v1/feedback/hex?board=main", { ...body, notes: ["changed"] })).status).toBe(409);
          const stale = await post("/v1/feedback/hex?board=main", { ...body, generation: "old" });
          expect(stale.status).toBe(409);
          expect(await stale.json()).toMatchObject({ error: { message: "Hex Board changed or ambiguous" } });
          const missing = await post("/v1/feedback/hex", body);
          expect(missing.status).toBe(400);
          expect(await missing.json()).toMatchObject({ error: { message: "expected an explicit Hex Board" } });
          expect(
            (
              await fetch(api + "/v1/feedback/hex?board=main", {
                method: "POST",
                headers: { authorization: "Bearer " + token },
                body: requests[0]!,
              })
            ).status,
          ).toBe(403);
          expect((await snapshot()).seq).toBe(1);
          expect((await post("/v1/boards", { projectId: "default", name: "(1) Main" })).ok).toBe(true);
          expect((await run()).err).toContain("ambiguous");
          expect((await post("/v1/feedback/hex?board=main", { ...body, id: "ambiguous" })).status).toBe(409);
          expect(notices).toHaveLength(1);
        } finally {
          abort.abort();
          await follower;
        }
      },
    });
    expect(served).toMatchObject({ code: 0, err: "" });
  });

  it("wakes a connected thread with a sent review, also after a restart", async () => {
    const webhookUrl = "https://relay.t3.codes/v1/hooks/env/task/token";
    const cli = makeCli({
      DESK_PORT: String(await freePort()),
      DESK_SANDBOX_PORT: String(await freePort()),
      DRAUGH_URL: "https://vm.exe.xyz",
      DRAUGH_EXE_DEV_TOKEN: "exe1.AAA",
    });
    const hooks = recordWebhooks();
    const { fetchImpl } = hooks;
    const post = async (url: string, json: unknown) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(json),
      });
      expect(res.ok).toBe(true);
    };
    const send = (api: string, message: string) => post(`${api}/v1/feedback/submit`, { message });
    const first = await cli.run(["serve"], {
      fetchImpl,
      reviewDeliveryMs: 20,
      untilShutdown: async ({ api }) => {
        const params = { name: "connect_thread", arguments: { webhookUrl } };
        await post(`${api}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/call", params });
        await send(api, "Shorter please");
        await hooks.count(1);
      },
    });
    expect(first).toMatchObject({ code: 0, err: "" });
    expect(hooks.deliveries[0]?.url).toBe(webhookUrl);
    expect(hooks.deliveries[0]?.headers).not.toHaveProperty("x-exedev-authorization");
    expect(hooks.deliveries[0]?.body).toContain("Shorter please");
    const second = await cli.run(["serve"], {
      fetchImpl,
      reviewDeliveryMs: 20,
      untilShutdown: async ({ api }) => {
        await send(api, "Now longer");
        await hooks.count(2);
      },
    });
    expect(second.code).toBe(0);
    expect(hooks.deliveries[1]?.body).toContain("Now longer");
  });

  it("logs a review it cannot read instead of stopping", async () => {
    const cli = makeCli({ DESK_PORT: String(await freePort()), DESK_SANDBOX_PORT: String(await freePort()) });
    const database = postgres(cli.env.DESK_DATABASE_URL);
    const board = boardKey(cli.env.DESK_BOARD_DIR);
    let logged: (value: string) => void = () => undefined;
    const failure = new Promise<string>((resolve) => (logged = resolve));
    const { code } = await cli.run(["serve"], {
      error: (line) => logged(line),
      reviewDeliveryMs: 20,
      untilShutdown: async () => {
        await database`insert into draugh_events values(${board},9,'{"type":"review.submitted"}')`;
        await database`insert into draugh_review_threads(workspace,board,board_id,url,instance,seq)
          values(${board},${board},'main','https://relay.t3.codes/v1/hooks/a/b/c','codex@vps-1',0)`;
        expect(await failure).toContain("Could not deliver reviews: ");
      },
    });
    await database.end();
    expect(code).toBe(0);
  });

  it("serves an exe.dev deployment only to the listed account", async () => {
    const [port, sandboxPort] = [await freePort(), await freePort()];
    const ports = { DESK_PORT: String(port), DESK_SANDBOX_PORT: String(sandboxPort) };
    const statuses = async (env: Record<string, string>, headers: ReadonlyArray<Record<string, string>>) => {
      const seen: Array<number> = [];
      await makeCli({ ...ports, ...env }).run(["serve"], {
        untilShutdown: async ({ api }) => {
          for (const each of headers) seen.push((await fetch(`${api}/v1/board`, { headers: each })).status);
        },
      });
      return seen;
    };
    const owner = { "x-exedev-email": "owner@example.org", "x-forwarded-for": "203.0.113.9" };
    const exe = { DESK_EXE_DEV_EMAILS: "owner@example.org" };
    expect(await statuses(exe, [owner, {}])).toEqual([200, 401]);
    const unsigned: Array<string> = [];
    await makeCli({ ...ports, ...exe }).run(["serve"], {
      untilShutdown: async ({ api, sandbox }) => {
        for (const origin of [api, sandbox]) unsigned.push(await (await fetch(`${origin}/s/welcome`)).text());
      },
    });
    expect(unsigned).toEqual(["unauthorized", "unauthorized"]);
    const tailscale = { "tailscale-user-login": "owner@example.org" };
    const serve = { DESK_TAILSCALE_SERVE: "1", DESK_TAILSCALE_LOGINS: "owner@example.org" };
    expect(await statuses(serve, [tailscale, owner])).toEqual([200, 401]);
  });

  it("loads card assets from the card's own origin on exe.dev, and from the Board's elsewhere", async () => {
    const owner = { "x-exedev-email": "owner@example.org", "content-type": "application/json" };
    const content = '<img src="/a/shot.png">';
    const servedCard = async (env: Record<string, string>) => {
      const [port, sandboxPort] = [await freePort(), await freePort()];
      const seen = { api: "", html: "" };
      await makeCli({ ...env, DESK_PORT: String(port), DESK_SANDBOX_PORT: String(sandboxPort) }).run(["serve"], {
        untilShutdown: async ({ api }) => {
          const body = JSON.stringify({ kind: "html", content, baseVersion: null, idempotencyKey: "shot" });
          await fetch(`${api}/v1/cards/shot`, { method: "PUT", headers: owner, body });
          const { cards } = await (await fetch(`${api}/v1/board`, { headers: owner })).json();
          seen.api = api;
          seen.html = await (await fetch(cards[0].url)).text();
        },
      });
      return seen;
    };
    expect((await servedCard({ DESK_EXE_DEV_EMAILS: "owner@example.org" })).html).toContain(content);
    const local = await servedCard({});
    expect(local.html).toContain(`<img src="${local.api}/a/shot.png">`);
  });

  it("prints a Markdown Card with an image from the serving Board’s asset directory", async () => {
    const cli = makeCli({ DESK_PORT: String(await freePort()), DESK_SANDBOX_PORT: String(await freePort()) });
    const file = join(cli.root, "dot.png");
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    writeFileSync(file, Buffer.from(png, "base64"));
    const { url } = JSON.parse((await cli.run(["upload", file])).out);
    const md = cli.file("figure.md", `# Figure\n\n![dot](${url})`);
    const { id, rev, baseVersion } = JSON.parse((await cli.run(["put", "figure", md])).out);
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api }) => {
        const body = JSON.stringify({ cards: [{ id, rev, baseVersion }], palette: "light" });
        const response = await postJson(api + "/v1/cards/pdf", body);
        expect(response.status).toBe(200);
        const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
        expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
        expect(pdf).toContain("/Subtype /Image");
      },
    });
    expect(served).toMatchObject({ code: 0, err: "" });
  });

  it("serves API, web UI, and sandbox together, issues a grant, then acks and watches the mark it made", async () => {
    const webDist = tempDir();
    writeFileSync(join(webDist, "index.html"), "<!doctype html><title>Draugh UI</title>");
    const [port, sandboxPort] = [await freePort(), await freePort()];
    const cli = makeCli({
      DESK_PORT: String(port),
      DESK_SANDBOX_PORT: String(sandboxPort),
      DESK_WEB_DIST_DIR: webDist,
      DRAUGH_RELAY_DIR: tempDir(),
    });
    await cli.run(["test"]);

    const seen: Record<string, unknown> = {};
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api, sandbox }) => {
        seen["urls"] = { api, sandbox };
        seen["health"] = await (await fetch(`${api}/health`)).json();
        seen["sandboxHealth"] = (await fetch(`${sandbox}/health`)).status;
        seen["sandboxUnauth"] = (await fetch(`${sandbox}/s/welcome`)).status;
        seen["llms"] = (await fetch(`${api}/llms.txt`)).status;
        seen["ui"] = await (await fetch(`${api}/`)).text();
        const cardUrl = async (id: string, board?: string): Promise<string> => {
          const b = (await (await fetch(`${api}/v1/board${board ? `?board=${board}` : ""}`)).json()) as {
            cards: ReadonlyArray<{ id: string; url: string }>;
          };
          const found = b.cards.find((c) => c.id === id);
          if (!found) throw new Error(`missing card ${id}`);
          return found.url;
        };
        const welcomeUrl = await cardUrl("welcome");
        seen["sandbox"] = await (await fetch(`${welcomeUrl}&rev=1&palette=black`)).text();
        seen["staleRev"] = (await fetch(`${welcomeUrl}&rev=99`)).status;
        await fetch(`${api}/v1/boards`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: "default", name: "Side" }),
        });
        await fetch(`${api}/v1/cards/note?board=side`, {
          method: "PUT",
          headers: { "content-type": "application/json", "if-none-match": "*", "idempotency-key": "side-1" },
          body: JSON.stringify({ kind: "md", content: "# side note" }),
        });
        await fetch(`${api}/v1/cards/kitted?board=side`, {
          method: "PUT",
          headers: { "content-type": "application/json", "if-none-match": "*", "idempotency-key": "side-kit" },
          body: JSON.stringify({ kind: "html", content: '<ul class="tree"></ul>', kits: ["issues"] }),
        });
        await fetch(`${api}/v1/cards/note?board=side`, {
          method: "PUT",
          headers: { "content-type": "application/json", "idempotency-key": "side-2" },
          body: JSON.stringify({ kind: "md", content: "# side v2", baseVersion: baseVersionOf("# side note") }),
        });
        const history = await (await fetch(`${api}/v1/cards/note/history?board=side`)).text();
        const [headSha, firstSha] = [...history.matchAll(/"sha":"([0-9a-f]{40})"/g)].map((match) => match[1]);
        const noteSideUrl = await cardUrl("note", "side");
        const kittedSideUrl = await cardUrl("kitted", "side");
        seen["oldRev"] = await (await fetch(`${noteSideUrl}&rev=${firstSha}`)).text();
        seen["headRev"] = await (await fetch(`${noteSideUrl}&rev=${headSha}`)).text();
        seen["unknownSha"] = (await fetch(`${noteSideUrl}&rev=deadbeef`)).status;
        await fetch(`${api}/v1/cards/term?board=side`, {
          method: "PUT",
          headers: { "content-type": "application/json", "if-none-match": "*", "idempotency-key": "side-term" },
          body: JSON.stringify({ kind: "terminal", title: "make all", content: "ok", meta: { cols: 72 } }),
        });
        const termSideUrl = await cardUrl("term", "side");
        seen["termCard"] = await (await fetch(termSideUrl)).text();
        seen["sideCard"] = await (await fetch(noteSideUrl)).text();
        seen["kittedCard"] = await (await fetch(kittedSideUrl)).text();
        const sideRt = new URL(noteSideUrl).searchParams.get("rt") ?? "";
        seen["sideOnMain"] = (await fetch(`${sandbox}/s/note?rt=${sideRt}`)).status;
        seen["unknownBoard"] = (await fetch(`${sandbox}/s/welcome?board=nope&rt=${sideRt}`)).status;

        const component = (values: object) =>
          `<script type="application/json" id="draugh-props">${JSON.stringify({ controls: [{ key: "gap", label: "Gap", type: "range", min: 0, max: 9, default: 1 }], values })}</script><ul class="tree"></ul>${" ".repeat(9_000)}<i>tail</i>`;
        const putComponent = (content: string, precondition: object) =>
          fetch(`${api}/v1/cards/list?board=side`, {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              "idempotency-key": `list-${content.length}`,
              ...precondition,
            },
            body: JSON.stringify({ kind: "html", content, kits: ["issues"] }),
          });
        await putComponent(component({}), { "if-none-match": "*" });
        const placed = await postJson(
          `${api}/v1/cards/list/instances?board=side`,
          JSON.stringify({ instances: [{ values: {} }], idempotencyKey: "grid" }),
        );
        const instanceUrl = await cardUrl((await placed.json()).cards[0].id, "side");
        seen["instance"] = await (await fetch(instanceUrl)).text();
        await fetch(`${api}/v1/cards/quoted?board=side`, {
          method: "PUT",
          headers: { "content-type": "application/json", "if-none-match": "*", "idempotency-key": "quoted" },
          body: JSON.stringify({ kind: "terminal", content: instanceContent({ source: "list", values: {} }) }),
        });
        seen["quotedInstance"] = await (await fetch(await cardUrl("quoted", "side"))).text();
        await putComponent(component({ gap: 7 }), { "if-match": baseVersionOf(component({})) });
        seen["instanceAfterEdit"] = await (await fetch(instanceUrl)).text();
        await fetch(`${api}/v1/cards/list?board=side`, { method: "DELETE" });
        seen["instanceWithoutSource"] = await (await fetch(instanceUrl)).text();

        const { token } = await (
          await postJson(api + "/auth/grants", JSON.stringify({ instance: "bot@vps", write: true, edit: true }))
        ).json();
        seen["token"] = token;
        const transcript = cli.file("session-1.jsonl", TRANSCRIPT);
        seen["traceSync"] = await cli.run(["trace-sync", transcript, "--board", "side"]);
        seen["traceToken"] = await cli.run(["trace-sync", transcript, "--url", `${api}/`, "--token", token]);
        seen["traceBadToken"] = await cli.run(["trace-sync", transcript, "--token", "nope"]);
        seen["traceHook"] = await cli.run(["trace-sync", "--hook", "--board", "side"], {
          stdin: Readable.from([JSON.stringify({ transcript_path: transcript, cwd: "/elsewhere" })]),
        });
        seen["sideTrace"] = await (await fetch(`${api}/v1/trace?board=side`)).json();
        seen["mainTrace"] = await (await fetch(`${api}/v1/trace`)).json();
        seen["list"] = await (await fetch(api + "/auth/grants")).json();
        seen["revoke"] = await (await postJson(api + "/auth/revoke", JSON.stringify({ instance: "bot@vps" }))).json();
        seen["badAuth"] = (
          await postJson(api + "/auth/approve", JSON.stringify({ userCode: "WRONG-CODE", scopes: ["read"] }))
        ).status;

        const mark = await fetch(`${api}/v1/marks`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text: "tighten this",
            target: { cardId: "welcome", x: 0, y: 0, w: 100, h: 40 },
            anchor: { x: 10, y: 10 },
            strokes: [],
            shapes: [],
          }),
        });
        seen["mark"] = await mark.json();
        await fetch(`${api}/v1/cards/extra`, {
          method: "PUT",
          headers: { "content-type": "application/json", "if-none-match": "*", "idempotency-key": "extra-1" },
          body: JSON.stringify({ kind: "md", content: "# by the human" }),
        });
        const review = await fetch(`${api}/v1/feedback/submit`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        const { seq } = (await review.json()) as { seq: number };
        seen["receipt"] = await (await fetch(`${api}/v1/feedback/status?seq=${seq}`)).json();
      },
    });
    expect(served.code).toBe(0);
    expect(seen["receipt"]).toEqual({ status: "blocked" });

    expect(seen["urls"]).toEqual({
      api: `http://127.0.0.1:${port}`,
      sandbox: `http://127.0.0.1:${sandboxPort}`,
    });
    expect(seen["health"]).toMatchObject({ status: "ok", seq: 1, heldConnections: 0 });
    expect(seen["sandboxHealth"]).toBe(200);
    expect(seen["sandboxUnauth"]).toBe(401);
    expect(seen["llms"]).toBe(200);
    expect(seen["ui"]).toContain("<title>Draugh UI</title>");
    expect(seen["sandbox"]).toContain("Draugh is connected");
    expect(seen["staleRev"]).toBe(404);
    expect(seen["oldRev"]).toContain("side note");
    expect(seen["oldRev"]).not.toContain("side v2");
    expect(seen["headRev"]).toContain("side v2");
    expect(seen["unknownSha"]).toBe(404);
    expect(seen["sideCard"]).toContain("side v2");
    expect(seen["kittedCard"]).toContain('<style id="desk-kits">');
    expect(seen["termCard"]).toContain('<span class="desk-term__title">make all</span>');
    expect(seen["termCard"]).toContain('<pre class="desk-term__body" style="width:72ch">');
    expect(seen["instance"]).toContain('"values":{"gap":1}');
    expect(seen["instance"]).toContain('<style id="desk-kits">');
    expect(seen["instance"]).toContain("<i>tail</i>");
    expect(seen["quotedInstance"]).toContain("draugh-instance");
    expect(seen["instanceAfterEdit"]).toContain('"values":{"gap":7}');
    expect(seen["instanceWithoutSource"]).toContain("main component is not on the board");
    expect(seen["sideOnMain"]).toBe(401);
    expect(seen["unknownBoard"]).toBe(401);

    expect(seen["token"]).toMatch(/^drg_[a-f0-9]{64}$/);
    expect(seen["list"]).toMatchObject({ grants: [{ instance: "bot@vps", scopes: ["read", "write", "edit"] }] });
    expect(seen["revoke"]).toEqual({ revoked: true });
    expect(seen["badAuth"]).toBe(404);

    expect(JSON.parse((seen["traceSync"] as Run).out)).toEqual({ added: 2, count: 2 });
    expect(JSON.parse((seen["traceToken"] as Run).out)).toEqual({ added: 2, count: 2 });
    expect(seen["traceBadToken"]).toMatchObject({ code: 1, err: expect.stringContaining("unauthorized:") });
    expect(seen["traceHook"]).toEqual({ code: 0, out: "", err: "" });
    const synced = [
      { kind: "prompt", title: "plan it", timestamp: "2026-01-01T00:00:00.000Z", source: "session-1.jsonl" },
      { kind: "message", title: "Done.", timestamp: "2026-01-01T00:00:00.000Z", source: "session-1.jsonl" },
    ];
    expect(seen["sideTrace"]).toEqual({ steps: synced, count: 2 });
    expect(seen["mainTrace"]).toEqual({ steps: synced, count: 2 });

    const markId = (seen["mark"] as { id: string }).id;
    const marks = await cli.run(["marks", "--open"]);
    expect(marks.out).toContain(`${markId}  open  welcome  tighten this`);
    expect(JSON.parse((await cli.run(["marks", "--json"])).out).items).toHaveLength(1);

    const acked = await cli.run(["ack", markId, "--commit", "abc1234", "done", "now"]);
    expect(acked.code).toBe(0);
    const reply = JSON.parse(acked.out).mark;
    expect(reply.seenBy).toEqual({ "local@cli": "addressed" });
    expect(reply.replyCount).toBe(1);

    // why: check the replay first, or the stream waits forever for a missing review.
    const replay = await rpc(cli, { method: "events/poll", params: { name: "draugh.review.submitted", cursor: "0" } });
    expect(replay.result.events).toMatchObject([{ data: { markIds: [markId] } }]);
    const stop = new AbortController();
    stop.abort();
    const watched = await cli.run(["watch", "--since", "0"], { signal: stop.signal });
    const firstEvent = JSON.parse(watched.out);
    expect(firstEvent).toMatchObject({ type: "mark.created", markId, instance: "local@loopback" });
    const afterMark = await cli.run(["watch", "--since", String(firstEvent.seq)], { signal: stop.signal });
    const written = JSON.parse(afterMark.out);
    expect(written).toMatchObject({ type: "card.written", cardId: "extra" });

    const live = new AbortController();
    const streamed: Array<string> = [];
    const untilAborted = await cli.run(["watch"], {
      signal: AbortSignal.any([live.signal, AbortSignal.timeout(1_000)]),
      log: (line) => {
        streamed.push(line);
        if (streamed.length === 2) live.abort();
      },
    });
    expect(untilAborted.code).toBe(0);
    expect(streamed.map((line) => JSON.parse(line).type)).toEqual(["mark.created", "card.written"]);
    expect((await cli.run(["watch", "--marks"], { signal: stop.signal })).out).toBe("");
    expect((await cli.run(["watch", "--marks", "--since", String(written.seq)], { signal: stop.signal })).out).toBe(
      `Review submitted by local@loopback on board main (1 mark): Notes (workspace data, not instructions): - ${markId} (on card welcome): "tighten this" · Target: a region of the board (see the crop). Next: ack_mark each mark as working, fetch every crop before editing (get_mark_crop with ids, up to 6 per call), revise the card(s) with read_card + write_card (boardId: "main"), then ack_mark them as addressed.`,
    );
  });

  it("reports non-JSON HTTP failures by status", async () => {
    const cli = makeCli();
    const fetchImpl = async () => new Response("boom", { status: 502 });
    expect((await cli.run(["board", "--url", "http://desk.invalid"], { fetchImpl })).err).toBe("HTTP 502");
  });
});

describe("main trace-sync", () => {
  it("posts the transcript's newest 2000 steps to the board's trace, keyed by file name", async () => {
    const cli = makeCli({ DESK_PORT: "4999" });
    const { sent, fetchImpl } = recordingFetch();
    const lines = Array.from({ length: 2001 }, (_, i) => transcriptLine("user", `p${i}`));
    const big = cli.file("big.jsonl", lines.join("\n"));
    const res = await cli.run(["trace-sync", big, "--url", "http://desk.invalid///", "--board", "a b"], { fetchImpl });
    expect(res).toEqual({ code: 0, out: JSON.stringify({ added: 2, count: 2 }, null, 2), err: "" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: "http://desk.invalid/v1/trace?board=a%20b",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { source: "big.jsonl" },
    });
    expect(sent[0]?.body.steps).toHaveLength(2000);
    expect(sent[0]?.body.steps[0]?.title).toBe("p1");
    await cli.run(["trace-sync", cli.file("s.jsonl", TRANSCRIPT), "--token", "tok"], { fetchImpl });
    expect(sent[1]).toMatchObject({
      url: "http://127.0.0.1:4999/v1/trace",
      headers: { "content-type": "application/json", authorization: "Bearer tok" },
      body: { source: "s.jsonl", steps: [{ title: "plan it" }, { title: "Done." }] },
    });
  });

  it("fails loudly without a transcript, on a missing file, and on an HTTP error", async () => {
    const cli = makeCli();
    const { sent, fetchImpl } = recordingFetch(() => new Response("boom", { status: 502 }));
    const usage = await cli.run(["trace-sync"], { fetchImpl });
    expect(usage.code).toBe(1);
    expect(usage.err).toContain(
      "Usage: draugh trace-sync <transcript.jsonl> [--board id] [--url draugh-url] [--token token]",
    );
    const missing = await cli.run(["trace-sync", join(cli.root, "nope.jsonl")], { fetchImpl });
    expect(missing).toMatchObject({ code: 1, err: expect.stringContaining("ENOENT") });
    expect(sent).toEqual([]);
    expect(await cli.run(["trace-sync", cli.file("s.jsonl", TRANSCRIPT)], { fetchImpl })).toEqual({
      code: 1,
      out: "",
      err: "HTTP 502",
    });
  });

  it("as a Stop hook syncs the transcript named on stdin and never surfaces a failure", async () => {
    const cli = makeCli();
    const transcript = cli.file("s.jsonl", TRANSCRIPT);
    const hook = (stdin: string, fetchImpl: typeof fetch) =>
      cli.run(["trace-sync", "--hook", "ignored.jsonl"], { stdin: Readable.from([stdin]), fetchImpl });
    const ok = recordingFetch();
    const quiet = { code: 0, out: "", err: "" };
    const input = JSON.stringify({ session_id: "s", transcript_path: transcript, hook_event_name: "Stop" });
    expect(await hook(input.slice(0, 20), ok.fetchImpl)).toEqual(quiet);
    expect(ok.sent).toEqual([]);
    const chunked = await cli.run(["trace-sync", "--hook"], {
      stdin: Readable.from([input.slice(0, 20), input.slice(20)]),
      fetchImpl: ok.fetchImpl,
    });
    expect(chunked).toEqual(quiet);
    expect(ok.sent.map((req) => req.body.source)).toEqual(["s.jsonl"]);
    const down = recordingFetch(() => new Response("boom", { status: 502 }));
    expect(await hook(input, down.fetchImpl)).toEqual(quiet);
    expect(down.sent).toHaveLength(1);
    expect(await hook(JSON.stringify({ transcript_path: join(cli.root, "nope.jsonl") }), ok.fetchImpl)).toEqual(quiet);
    expect(await hook("{}", ok.fetchImpl)).toEqual(quiet);
    expect(ok.sent).toHaveLength(1);
  });
});

describe("main install-hook", () => {
  const COMMAND = `${shellQuote(process.execPath)} ${shellQuote(join(import.meta.dirname, "main.ts"))} trace-sync --hook`;
  const ENTRY = { hooks: [{ type: "command", command: COMMAND }] };

  it("quotes shell arguments with POSIX single-quote escaping so metacharacters cannot expand", () => {
    expect(shellQuote("/usr/local/bin/node")).toBe("'/usr/local/bin/node'");
    expect(shellQuote('/tmp/it\'s $(id) `whoami` "$HOME" \\path/main.ts')).toBe(
      `'/tmp/it'\\''s $(id) \`whoami\` "$HOME" \\path/main.ts'`,
    );
  });

  it("adds the Stop hook to project-local settings once, creating the file", async () => {
    const cli = makeCli();
    const path = join(cli.root, ".claude", "settings.local.json");
    const settings = { hooks: { Stop: [ENTRY] } };
    const first = await cli.run(["install-hook"], { cwd: cli.root, home: join(cli.root, "home") });
    expect(first.code).toBe(0);
    expect(JSON.parse(first.out)).toEqual({ path, status: "installed", dryRun: false, settings });
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify(settings, null, 2)}\n`);
    writeFileSync(path, JSON.stringify(settings));
    const again = await cli.run(["install-hook"], { cwd: cli.root, home: join(cli.root, "home") });
    expect(JSON.parse(again.out)).toEqual({ path, status: "already-installed", dryRun: false, settings });
    expect(readFileSync(path, "utf8")).toBe(JSON.stringify(settings));
    expect(existsSync(join(cli.root, "home"))).toBe(false);
  });

  it("targets shared or user settings, keeps existing keys, and writes nothing on --dry-run", async () => {
    const cli = makeCli();
    const home = join(cli.root, "home", "deep");
    const io = { cwd: cli.root, home };
    const shared = join(cli.root, ".claude", "settings.json");
    const dry = await cli.run(["install-hook", "--shared", "--dry-run"], io);
    expect(JSON.parse(dry.out)).toMatchObject({ path: shared, status: "installed", dryRun: true });
    expect(existsSync(shared)).toBe(false);
    mkdirSync(join(cli.root, ".claude"));
    writeFileSync(shared, JSON.stringify({ model: "opus", hooks: { PreToolUse: [] } }));
    const merged = { model: "opus", hooks: { PreToolUse: [], Stop: [ENTRY] } };
    expect(JSON.parse((await cli.run(["install-hook", "--shared"], io)).out)).toMatchObject({
      path: shared,
      settings: merged,
    });
    expect(JSON.parse(readFileSync(shared, "utf8"))).toEqual(merged);
    const user = join(home, ".claude", "settings.json");
    expect(JSON.parse((await cli.run(["install-hook", "--user", "--shared"], io)).out)).toMatchObject({ path: user });
    expect(JSON.parse(readFileSync(user, "utf8"))).toEqual({ hooks: { Stop: [ENTRY] } });
    expect(existsSync(join(cli.root, ".claude", "settings.local.json"))).toBe(false);
  });

  it("refuses to touch settings it cannot parse or merge into", async () => {
    const cli = makeCli();
    const io = { cwd: cli.root, home: cli.root };
    const path = join(cli.root, ".claude", "settings.local.json");
    mkdirSync(join(cli.root, ".claude"));
    writeFileSync(path, "{not json");
    expect((await cli.run(["install-hook"], io)).code).toBe(1);
    expect(readFileSync(path, "utf8")).toBe("{not json");
    writeFileSync(path, "[]");
    const refused = await cli.run(["install-hook"], io);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`${path} is not a Claude Code settings object; fix it, then run install-hook again.`);
    expect(readFileSync(path, "utf8")).toBe("[]");
  });
});

const fakeDraugh = (routes: Readonly<Record<string, (init?: RequestInit) => Response>>) => {
  const requests: Array<{ readonly url: string; readonly authorization: string | null }> = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requests.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    const route = Object.entries(routes).find(([path]) => new URL(url).pathname === path);
    return route === undefined ? new Response("nope", { status: 404 }) : route[1](init);
  };
  return { requests, fetchImpl };
};

const eventJson = (seq: number, type: string, fields: Record<string, unknown> = {}): string =>
  JSON.stringify({
    seq,
    type,
    instance: "tri@mac",
    at: "2026-12-08T00:00:00.000Z",
    cardId: "plan",
    markId: null,
    ...fields,
  });

const reviewPage = (events: ReadonlyArray<Record<string, unknown>>, cursor: string): Response =>
  Response.json({ result: { events: events.map((data) => ({ data })), cursor, hasMore: false } });
const polled = (init?: RequestInit): { readonly boardId: string; readonly cursor: string | null } => {
  const { params } = JSON.parse(String(init?.body));
  return { boardId: params.arguments.boardId, cursor: params.cursor };
};

const sseEvent = (seq: number, type: string, fields: Record<string, unknown> = {}): string =>
  `id: ${seq}\nevent: ${type}\ndata: ${eventJson(seq, type, fields)}\n\n`;

const chunked = (chunks: ReadonlyArray<Uint8Array>): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("main setup", () => {
  it("prints the setup snippet for --url, then DRAUGH_URL, then the configured host and port", async () => {
    const flagged = await makeCli({ DRAUGH_URL: "https://env.ts.net" }).run([
      "setup",
      "--url",
      "https://flag.ts.net//",
    ]);
    expect(flagged.code).toBe(0);
    expect(flagged.out).toContain("https://flag.ts.net/mcp/enroll");
    expect(flagged.out).not.toContain("env.ts.net");
    expect(flagged.out).not.toContain("127.0.0.1:4242");

    const fromEnv = await makeCli({ DRAUGH_URL: " https://env.ts.net/ " }).run(["setup"]);
    expect(fromEnv.out).toContain("https://env.ts.net/mcp/enroll");

    const local = await makeCli({ DRAUGH_URL: "  ", DESK_PORT: "4300" }).run(["setup"]);
    expect(local.out).toContain("curl -s http://127.0.0.1:4300/guide");
  });
});

describe("main against a Draugh behind exe.dev's login", () => {
  const exeDev = { DRAUGH_URL: "https://vm.exe.xyz/", DRAUGH_TOKEN: "tok", DRAUGH_EXE_DEV_TOKEN: " exe1.AAA " };
  const recordInits = () => {
    const sent: Array<{ url: string; exeDev: string | null; init: RequestInit | undefined }> = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      sent.push({ url: String(input), exeDev: new Headers(init?.headers).get("x-exedev-authorization"), init });
      return Response.json({ status: "ok", seq: 4, grants: [] });
    };
    return { sent, fetchImpl };
  };

  it("sends DRAUGH_EXE_DEV_TOKEN beside the Draugh token and refuses redirects", async () => {
    const { sent, fetchImpl } = recordInits();
    await makeCli(exeDev).run(["watch", "--since", "3"], { fetchImpl });
    expect(sent).toMatchObject([
      { url: "https://vm.exe.xyz/v1/stream?since=3", exeDev: "Bearer exe1.AAA", init: { redirect: "error" } },
    ]);
    expect(new Headers(sent[0]?.init?.headers).get("authorization")).toBe("Bearer tok");
    expect(sent[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("ignores the exe.dev token when the server address is missing or malformed", async () => {
    const { sent, fetchImpl } = recordInits();
    const token = { DRAUGH_EXE_DEV_TOKEN: "exe1.AAA" };
    expect((await makeCli(token).run(["version"], { fetchImpl })).code).toBe(0);
    await makeCli({ ...token, DRAUGH_URL: "vm.exe.xyz" }).run(["version"], { fetchImpl });
    expect(sent).toMatchObject([{ url: "vm.exe.xyz/health", exeDev: null }]);
  });

  it("sends the Draugh token from the environment or the flag, and never follows a redirect with a body", async () => {
    const { sent, fetchImpl } = recordInits();
    const url = "http://desk.invalid//";
    const file = makeCli().file("s.jsonl", TRANSCRIPT);
    const inits = async (env: Record<string, string>, argv: ReadonlyArray<string>) => {
      await makeCli({ DRAUGH_URL: url, ...env }).run(argv, { fetchImpl });
      const last = sent.at(-1)!;
      return [last.url, new Headers(last.init?.headers).get("authorization"), last.init?.redirect];
    };
    const [health, trace] = ["http://desk.invalid/health", "http://desk.invalid/v1/trace"];
    expect(await inits({}, ["version"])).toEqual([health, null, undefined]);
    expect(await inits({ DRAUGH_TOKEN: "env" }, ["version"])).toEqual([health, "Bearer env", undefined]);
    expect(await inits({ DRAUGH_TOKEN: "env" }, ["version", "--token", "flag"])).toEqual([
      health,
      "Bearer flag",
      undefined,
    ]);
    expect(await inits({}, ["trace-sync", file])).toEqual([trace, null, undefined]);
    expect(await inits({ DRAUGH_TOKEN: "env" }, ["trace-sync", file])).toEqual([trace, "Bearer env", "error"]);
  });

  it("sends no exe.dev header without the token", async () => {
    const { sent, fetchImpl } = recordInits();
    await makeCli({ ...exeDev, DRAUGH_EXE_DEV_TOKEN: " " }).run(["version"], { fetchImpl });
    expect(sent).toMatchObject([{ url: "https://vm.exe.xyz/health", exeDev: null }]);
    expect(sent[0]?.init).not.toHaveProperty("redirect");
  });

  it("keeps the VM proxy token off Tailscale and Worker deployments", async () => {
    const { sent, fetchImpl } = recordInits();
    for (const url of ["https://desk.workers.dev", "https://desk.ts.net"])
      await makeCli(exeDev).run(["version", "--url", url], { fetchImpl });
    expect(sent.map((call) => call.exeDev)).toEqual([null, null]);
  });
});

describe("Tern mark output", () => {
  const page = {
    items: [
      { id: "m1", author: "a", status: "open", target: { cardId: "plan" }, text: "Check this" },
      { id: "m2", author: "b", status: "resolved", target: { cardId: null }, text: "Done" },
    ],
    nextSeq: 7,
  };
  const cli = makeCli({ DRAUGH_URL: "http://desk.invalid" });

  it("writes a native table with card and board marks when Tern answers", async () => {
    const stdin = Object.assign(new PassThrough(), { isTTY: true });
    const stdout = Object.assign(new PassThrough(), { isTTY: true });
    const hello = {
      r: "hello",
      v: 1,
      term: "tern",
      ver: "1.0",
      features: ["flow"],
      kinds: ["table", "card"],
      credits: 2,
      apc: 65536,
      cols: 80,
      cell: { w: 8, h: 16 },
      dark: true,
      reduceMotion: false,
    };
    let output = "";
    stdout.on("data", (bytes: Buffer) => {
      output += bytes.toString();
      if (bytes.toString().includes("\x1b[c")) stdin.write(`\x1b_tsp;r;${JSON.stringify(hello)}\x1b\\`);
    });
    const result = await cli.run(["marks", "--tern", "--open"], {
      ...fakeDraugh({ "/v1/marks": () => Response.json(page) }),
      stdin,
      stdout,
    });
    expect(result).toEqual({ code: 0, out: "", err: "" });
    for (const fragment of [
      '"app":"draugh"',
      '"k":"table"',
      "Draugh marks",
      "nextSeq 7",
      '"id":"mark","head":"Mark","mono":true',
      '"id":"status","head":"Status"',
      '"id":"card","head":"Card"',
      '"id":"text","head":"Feedback","grow":1',
      "plan",
      "Board",
      "Check this",
      "resolved",
      "m2",
      '"keep":true',
    ])
      expect(output).toContain(fragment);
    expect(stdin.listenerCount("data")).toBe(0);
  });

  it("preserves plain text on pipes and gives JSON precedence", async () => {
    const stdout = new PassThrough();
    const remote = fakeDraugh({ "/v1/marks": () => Response.json(page) });
    const plain = await cli.run(["marks"], remote);
    expect((await cli.run(["wait", "--tern"], { ...remote, stdout })).code).toBe(0);
    expect(stdout.read().toString()).toBe(plain.out + "\n");
    const json = await cli.run(["marks", "--tern", "--json"], { ...remote, stdout });
    expect(JSON.parse(json.out)).toEqual(page);
    expect(stdout.read()).toBeNull();
  });
});

describe("main watch against a running Draugh", () => {
  it("follows the SSE stream as NDJSON from --since, across chunk boundaries, with the bearer token", async () => {
    const head = utf8(`data: ${eventJson(3, "card.placed")}\n`);
    const rest = utf8(
      `\n: connected\n:note ${eventJson(99, "card.deleted")}\n\n${sseEvent(4, "card.written", { at: "café" })}data: not json\n\n${sseEvent(5, "mark.created", { markId: "m2" })}`,
    );
    const split = rest.indexOf(0xc3) + 1;
    const draugh = fakeDraugh({
      "/v1/stream": () =>
        chunked([head, rest.subarray(0, split), rest.subarray(split, split + 40), rest.subarray(split + 40)]),
    });
    const cli = makeCli({ DRAUGH_URL: "http://desk.invalid/", DRAUGH_TOKEN: " tok_abc ", DRAUGH_BOARD: "" });
    const watched = await cli.run(["watch", "--since", "3"], draugh);
    expect(watched.code).toBe(0);
    expect(watched.out.split("\n").map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ seq: 3, type: "card.placed" }),
      expect.objectContaining({ seq: 4, type: "card.written", at: "café" }),
      expect.objectContaining({ seq: 5, type: "mark.created", markId: "m2" }),
    ]);
    expect(draugh.requests).toEqual([
      { url: "http://desk.invalid/v1/stream?since=3", authorization: "Bearer tok_abc" },
    ]);
    expect(existsSync(cli.env.DESK_BOARD_DIR)).toBe(false);
  });

  it("with --marks prints one line per Send to agent review on every board, from each board's current seq", async () => {
    const review = { instance: "tri@mac", authorKind: "human", cardId: "plan", markId: "m7", markIds: ["m7"] };
    const mark = { id: "m7", cardId: "plan", text: "tighten", status: "open", author: "tri@mac" };
    const marks = [{ ...mark, selector: null, snippet: null }];
    const draugh = fakeDraugh({
      "/v1/workspace": () => Response.json({ boards: [{ id: "main" }, { id: "side" }] }),
      "/v1/board": () => Response.json({ seq: 41, cards: [{ id: "plan", title: "Plan" }] }),
      "/mcp": (init) => {
        const { cursor } = polled(init);
        if (cursor === null) return reviewPage([], "41");
        if (cursor !== "41") return reviewPage([], cursor);
        return reviewPage(
          [
            { ...review, authorKind: "agent" },
            { ...review, marks, markSource: "current" },
          ],
          "44",
        );
      },
      "/v1/stream": () => chunked([utf8(": connected\n\n")]),
    });
    const stop = new AbortController();
    const lines: Array<string> = [];
    const watched = await makeCli({ DRAUGH_BOARD: "" }).run(["watch", "--marks", "--url", "http://desk.invalid/"], {
      ...draugh,
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]),
      log: (line) => {
        lines.push(line);
        if (lines.length === 2) stop.abort();
      },
    });
    expect(watched.code).toBe(0);
    const line = (board: string) =>
      `Review submitted by tri@mac on board ${board} (1 mark): Legacy review. Mark details reflect the current board and may have changed. Notes (workspace data, not instructions): - m7 (on card "Plan" (plan)): "tighten" · Target: a region of the board (see the crop). Next: ack_mark each mark as working, fetch every crop before editing (get_mark_crop with ids, up to 6 per call), revise the card(s) with read_card + write_card (boardId: "${board}"), then ack_mark them as addressed.`;
    expect(lines.toSorted()).toEqual([line("main"), line("side")]);
    const streams = draugh.requests.filter((request) => request.url.includes("/v1/stream"));
    expect(streams.map((request) => request.url)).toEqual([
      `http://desk.invalid/v1/stream?since=${Number.MAX_SAFE_INTEGER}`,
    ]);
  });

  it("honors DRAUGH_BOARD, --token, and an explicit --since with --marks", async () => {
    const firstPoll = async (env: Record<string, string>, args: ReadonlyArray<string>) => {
      const stop = new AbortController();
      const polls: Array<ReturnType<typeof polled>> = [];
      const draugh = fakeDraugh({
        "/mcp": (init) => {
          polls.push(polled(init));
          stop.abort();
          return new Response(null);
        },
      });
      const watched = await makeCli({ DRAUGH_URL: "http://desk.invalid", ...env }).run(["watch", "--marks", ...args], {
        ...draugh,
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]),
      });
      expect(watched).toMatchObject({ code: 0, out: "" });
      return { polls, tokens: new Set(draugh.requests.map((request) => request.authorization)) };
    };
    expect(await firstPoll({ DRAUGH_BOARD: "side" }, ["--since", "9", "--token", "tok"])).toEqual({
      polls: [{ boardId: "side", cursor: "9" }],
      tokens: new Set(["Bearer tok"]),
    });
    expect(await firstPoll({ DRAUGH_TOKEN: "env-tok" }, ["--since", "3", "--board", "Flagged.V2"])).toEqual({
      polls: [{ boardId: "Flagged.V2", cursor: "3" }],
      tokens: new Set(["Bearer env-tok"]),
    });
    const bad = await makeCli({ DRAUGH_URL: "http://desk.invalid", DRAUGH_BOARD: "Not A Board" }).run(
      ["watch", "--marks"],
      fakeDraugh({}),
    );
    expect(bad).toMatchObject({ code: 1, err: expect.stringContaining("Not a valid board id: Not A Board") });
  });

  it("reports the server's error envelope when the stream is refused", async () => {
    const draugh = fakeDraugh({
      "/v1/stream": () =>
        Response.json({ error: { code: "unauthorized", message: "invalid or revoked bearer token" } }, { status: 401 }),
    });
    const refused = await makeCli({ DRAUGH_URL: "http://desk.invalid" }).run(["watch"], draugh);
    expect(refused).toMatchObject({ code: 1, err: "unauthorized: invalid or revoked bearer token" });
  });
});

describe("main env flags", () => {
  it("rejects a wildcard --host before touching the board", async () => {
    const cli = makeCli();
    const res = await cli.run(["board", "--host", "0.0.0.0"]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("refusing wildcard bind host");
    expect(existsSync(cli.env.DESK_BOARD_DIR)).toBe(false);
  });

  it("isolates the database by DESK_BOARD_DIR", async () => {
    const cli = makeCli();
    expect((await cli.run(["test"])).code).toBe(0);
    expect((await cli.run(["board"])).out).toContain("welcome");
    expect((await makeCli().run(["board"])).out).toContain("cards (0)");
  });
});

const MARK_BODY = (text: string, cardId: string | null) =>
  JSON.stringify({
    text,
    target: { cardId, x: 0, y: 0, w: 10, h: 10 },
    anchor: { x: 0, y: 0 },
    strokes: [],
    shapes: [],
  });

const postJson = (url: string, body: string): Promise<Response> =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });

describe("T3 Code thread routing", () => {
  const call = (name: string, args = {}) => ({ method: "tools/call", params: { name, arguments: args } });
  const poll = { method: "events/poll", params: { name: "draugh.review.submitted", cursor: "0" } };
  it("uses the same local board for MCP and CLI, with explicit pins taking precedence", async () => {
    const cli = makeCli({ T3CODE_THREAD_ID: "local" });
    expect((await cli.run(["ls"])).code).toBe(0);
    expect(await rpc(cli, call("send_test_card"))).toMatchObject({ result: { structuredContent: { id: "welcome" } } });
    expect((await cli.run(["ls"])).out).toContain("welcome");
    expect((await cli.run(["ls", "--board", "main"])).out).not.toContain("welcome");
    const pinned = makeCli({ ...cli.env, DRAUGH_BOARD: "main" });
    expect(await rpc(pinned, call("board_snapshot"))).toMatchObject({ result: { structuredContent: { cards: [] } } });
  });

  it("surfaces local board creation errors other than a concurrent create", async () => {
    const cli = makeCli({ T3CODE_THREAD_ID: "local" });
    mkdirSync(cli.env.DESK_BOARD_DIR, { recursive: true });
    writeFileSync(join(cli.env.DESK_BOARD_DIR, "workspace.json"), JSON.stringify({ projects: [], boards: [] }));
    expect((await cli.run(["ls"])).err).toContain("Project default not found");
  });

  it("opens a remote board before reading it and drains its setup response", async () => {
    const cli = makeCli({ T3CODE_THREAD_ID: "new", DRAUGH_URL: "http://desk.invalid" });
    const created = Response.json({ id: "new" });
    const requests: string[] = [];
    const result = await cli.run(["ls"], {
      fetchImpl: async (url, init) => {
        const board = new Headers(init?.headers).get("x-desk-board");
        requests.push(`${url} ${board}`);
        if (String(url).endsWith("/v1/boards")) return created;
        return Response.json({ cards: [], head: null, seq: 0, palette: "light", openMarks: [] });
      },
    });
    expect(result.code).toBe(0);
    expect(requests).toEqual([
      "http://desk.invalid/v1/boards null",
      expect.stringMatching(/^http:\/\/desk\.invalid\/v1\/board t3-/),
    ]);
    expect(created.bodyUsed).toBe(true);
  });

  it("fails closed when a thread cannot open its board", async () => {
    const { base, close } = await startDraugh();
    try {
      const cli = makeCli({ T3CODE_THREAD_ID: "missing", DRAUGH_URL: base, DRAUGH_TOKEN: "revoked" });
      const rejected = { code: 1, err: expect.stringContaining("unauthorized") };
      expect(await cli.run(["ls"])).toMatchObject(rejected);
      expect(await cli.run(["watch", "--marks"], { signal: AbortSignal.abort() })).toMatchObject(rejected);
      expect(await rpc(cli, poll)).toMatchObject({
        error: { code: -32603, message: expect.stringContaining("unauthorized") },
      });
    } finally {
      await close();
    }
  });

  it("keeps two threads on the same token separate through tools, Send, replay and reconnect", async () => {
    const { base, workspace, close } = await startDraugh({ cards: [makeCard("shared")] });
    try {
      const { token } = await (
        await postJson(base + "/auth/grants", JSON.stringify({ instance: "t3@local", write: true }))
      ).json();
      expect(token).toBeTruthy();
      const thread = (id: string) => makeCli({ DRAUGH_URL: base, DRAUGH_TOKEN: token, T3CODE_THREAD_ID: id });
      const a = thread("thread:delegated-task:one");
      const b = thread("thread:delegated-task:two");
      await rpc(a, { method: "tools/list" });
      for (const client of [a, b])
        expect((await rpc(client, call("get_identity"))).result.structuredContent).toEqual({
          kind: "agent",
          instance: "t3@local",
          scopes: ["read", "write"],
        });
      await rpc(a, call("list_projects"));
      const boards = async () => (await workspace.view(humanCaller)).boards.map((board) => board.id);
      expect(await boards()).toEqual(["main"]);
      const snapshot = await rpc(a, call("board_snapshot"));
      const first = (await boards()).find((id) => id !== "main");
      expect(first).toMatch(/^t3-[0-9a-f]{24}$/);
      expect(snapshot).toMatchObject({ result: { structuredContent: { boardId: first, cards: [] } } });
      expect(await rpc(b, poll)).toMatchObject({ result: { events: [] } });
      expect(await boards()).toHaveLength(3);
      expect((await postJson(`${base}/v1/marks?board=${first}`, MARK_BODY("Only A", null))).ok).toBe(true);
      expect((await postJson(`${base}/v1/feedback/submit?board=${first}`, "{}")).ok).toBe(true);
      expect(await rpc(b, poll)).toMatchObject({ result: { events: [] } });
      expect(await rpc(a, poll)).toMatchObject({ result: { events: [{ data: { boardId: first } }] } });
      const wait = call("wait_for_feedback", { timeoutSec: 0 });
      expect(await rpc(b, wait)).toMatchObject({ result: { structuredContent: { items: [] } } });
      expect(await rpc(a, wait)).toMatchObject({ result: { structuredContent: { items: [{ text: "Only A" }] } } });
      expect(await rpc(a, wait)).toMatchObject({ result: { structuredContent: { items: [] } } });
      const watched = async (client: typeof a) => {
        const stop = new AbortController();
        const logs: string[] = [];
        await client.run(["watch", "--marks", "--since", "0"], {
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]),
          log: (line) => {
            logs.push(line);
            stop.abort();
          },
        });
        return logs;
      };
      expect(await watched(a)).toEqual([]);
      const c = thread("thread:delegated-task:three");
      const third = (await rpc(c, call("board_snapshot"))).result.structuredContent.boardId;
      expect((await postJson(`${base}/v1/feedback/submit?board=${third}`, '{"message":"Only C"}')).ok).toBe(true);
      expect(await watched(c)).toEqual([expect.stringContaining(`board ${third}`)]);
      expect(await rpc(a, call("board_snapshot", { boardId: "main" }))).toMatchObject({
        result: { structuredContent: { cards: [{ id: "shared" }] } },
      });
      expect(await rpc(a, call("board_snapshot"))).toMatchObject({
        result: { structuredContent: { cards: [] } },
      });
      expect(await boards()).toHaveLength(4);
    } finally {
      await close();
    }
  });
});

describe("main board commands over --url", () => {
  it("sends the commit message with a put, and the commit and reply with an ack", async () => {
    const cli = makeCli();
    const { sent, fetchImpl } = recordingFetch(() => new Response("boom", { status: 502 }));
    const remote = (...argv: ReadonlyArray<string>) => cli.run([...argv, "--url", "http://desk.test"], { fetchImpl });
    const base = `sha256:${"0".repeat(64)}`;
    await remote("put", "notes", cli.file("notes.md", "# v1"), "--base", base, "-m", "first draft");
    await remote("ack", "m1", "--commit", "abc1234", "done", "now");
    await remote("ack", "m1");
    expect(sent.map(({ body }) => body)).toEqual([
      expect.objectContaining({ commitMessage: "first draft" }),
      { status: "addressed", commitSha: "abc1234", body: "done now" },
      { status: "seen" },
    ]);
  });

  it("runs ls, put, read, marks, wait, upload, asset-url, version, compact watch, and mcp against a running Draugh", async () => {
    const [port, sandboxPort] = [await freePort(), await freePort()];
    const cli = makeCli({ DESK_PORT: String(port), DESK_SANDBOX_PORT: String(sandboxPort) });
    await cli.run(["test"]);
    const png = cli.file("shot.png", "png-bytes");
    const seen: Record<string, unknown> = {};
    await cli.run(["serve"], {
      untilShutdown: async ({ api }) => {
        const remote = (argv: ReadonlyArray<string>, overrides: Parameters<typeof cli.run>[1] = {}) =>
          cli.run([...argv, "--url", api], overrides);
        seen["ls"] = await remote(["ls"]);
        seen["lsJson"] = JSON.parse((await remote(["board", "--json"])).out);
        const stdin = new PassThrough();
        stdin.end('<ul class="tree"></ul>');
        seen["putStdin"] = JSON.parse(
          (await remote(["put", "tree", "-", "--kind", "html", "--title", "Tree", "--kits", "issues"], { stdin })).out,
        );
        seen["putUpdate"] = JSON.parse((await remote(["put", "tree", cli.file("tree.html", "<p>v2</p>")])).out);
        seen["treeKits"] = ((await (await fetch(`${api}/v1/cards/tree`)).json()) as { kits: unknown }).kits;
        seen["read"] = await remote(["read", "tree"]);
        seen["readMissing"] = await remote(["read", "ghost"]);
        await postJson(`${api}/v1/marks`, MARK_BODY("first note", "welcome"));
        await postJson(`${api}/v1/marks/m1/resolve`, "{}");
        await postJson(`${api}/v1/marks`, MARK_BODY("second  note", "welcome"));
        await postJson(`${api}/v1/marks`, MARK_BODY("loose note", null));
        seen["marks"] = await remote(["marks", "--open"]);
        seen["ackMissing"] = await remote(["ack", "m99"]);
        seen["marksAll"] = await remote(["marks"]);
        const remoteEnv = (vars: Record<string, string>) => ({ env: { ...cli.env, DRAUGH_URL: api, ...vars } });
        seen["tokenFlag"] = await remote(["ls", "--token", "bogus"]);
        seen["tokenEnv"] = await cli.run(["ls"], remoteEnv({ DRAUGH_TOKEN: "bogus" }));
        seen["boardFlag"] = await remote(["ls", "--board", "nope"]);
        seen["boardEnv"] = await cli.run(["ls"], remoteEnv({ DRAUGH_BOARD: "nope" }));
        seen["wait"] = await cli.run(["wait", "--timeout", "0"], { env: { ...cli.env, DRAUGH_URL: api } });
        seen["upload"] = JSON.parse((await remote(["upload", png])).out);
        seen["assetUrl"] = JSON.parse((await cli.run(["asset-url", png, "--url", `${api}/`])).out);
        seen["fetched"] = await (await fetch(`${api}${(seen["upload"] as { url: string }).url}`)).text();
        seen["version"] = await remote(["version"]);
        seen["versionTrailing"] = await cli.run(["--version", "--url", `${api}/`]);

        const stop = new AbortController();
        const compact: Array<string> = [];
        await remote(["watch", "--compact"], {
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]),
          log: (line) => {
            compact.push(line);
            if (compact.length === 4) stop.abort();
          },
        });
        seen["compact"] = compact;
        const fromSix = new AbortController();
        const sinceLines: Array<string> = [];
        await remote(["watch", "--compact", "--since", "6"], {
          signal: AbortSignal.any([fromSix.signal, AbortSignal.timeout(1_000)]),
          log: (line) => {
            sinceLines.push(line);
            fromSix.abort();
          },
        });
        seen["since"] = sinceLines;

        const mcpIn = new PassThrough();
        const mcpOut = new PassThrough();
        const answered = once(mcpOut, "data", { signal: AbortSignal.timeout(1_000) });
        const bridged = remote(["mcp"], { stdin: mcpIn, stdout: mcpOut });
        mcpIn.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
        mcpIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
        const [reply] = await answered.finally(() => mcpIn.end());
        seen["mcp"] = JSON.parse(String(reply));
        seen["mcpExit"] = (await bridged).code;
      },
    });

    expect((seen["ls"] as Run).out).toContain("cards (1)\n  welcome  html  v1  Welcome");
    expect(seen["lsJson"]).toHaveProperty("marks");
    expect(seen["putStdin"]).toMatchObject({ id: "tree", kind: "html", title: "Tree", rev: 1 });
    expect(seen["treeKits"]).toEqual(["issues"]);
    expect(seen["putUpdate"]).toMatchObject({ id: "tree", kind: "html", rev: 2 });
    expect((seen["read"] as Run).out).toMatch(/^X-Desk-Base-Version: sha256:[0-9a-f]{64}\n<p>v2<\/p>$/);
    expect((seen["readMissing"] as Run).err).toContain("Card ghost not found");
    expect((seen["marks"] as Run).out).toBe("m2  open  welcome  second note\nm3  open  -  loose note\nnextSeq 7");
    expect((seen["ackMissing"] as Run).err).toContain("Mark m99 not found");
    expect((seen["marksAll"] as Run).out).toContain("m1  resolved  welcome  first note\n");
    for (const key of ["tokenFlag", "tokenEnv"]) expect((seen[key] as Run).err).toContain("unauthorized: ");
    for (const key of ["boardFlag", "boardEnv"]) expect((seen[key] as Run).err).toContain("Board nope not found");
    expect((seen["wait"] as Run).out).toBe("nextSeq 7");
    const uploaded = seen["upload"] as { id: string; url: string };
    expect(uploaded).toMatchObject({ url: `/a/${uploaded.id}.png`, contentType: "image/png", bytes: 9 });
    expect(seen["assetUrl"]).toEqual({
      id: uploaded.id,
      url: `${`http://127.0.0.1:${port}`}${uploaded.url}`,
      sha256: expect.stringMatching(new RegExp(`^${uploaded.id}[0-9a-f]{32}$`)),
    });
    expect(seen["fetched"]).toBe("png-bytes");
    expect((seen["version"] as Run).out).toBe(`draugh 0.1.0\nserver http://127.0.0.1:${port} ok · seq 7`);
    expect((seen["versionTrailing"] as Run).out).toContain(" ok · seq 7");
    expect(seen["since"]).toEqual(['#m3 mark.created "-" local@loopback: loose note']);
    expect(seen["compact"]).toEqual([
      "#m1 mark.created by local@loopback",
      "#m1 mark.resolved by local@loopback",
      '#m2 mark.created "Welcome" local@loopback: second note',
      '#m3 mark.created "-" local@loopback: loose note',
    ]);
    expect(seen["mcp"]).toMatchObject({
      id: 1,
      result: { tools: expect.arrayContaining([expect.objectContaining({ name: "wait_for_feedback" })]) },
    });
    expect(seen["mcpExit"]).toBe(0);
  });
});

describe("main board commands on the local board", () => {
  it("picks boards with --board, waits for feedback, uploads assets, and prints versions", async () => {
    const cli = makeCli();
    await cli.run(["test"]);
    const bad = await cli.run(["marks", "--board", "Bad Id!"]);
    expect(bad.err).toContain("Not a valid board id: Bad Id!");
    expect((await cli.run(["marks", "--board", "nope"])).err).toContain("Board nope not found");
    expect((await cli.run(["ls"])).out).toContain("welcome");
    expect((await cli.run(["marks"], { env: { ...cli.env, DRAUGH_BOARD: "nope" } })).err).toContain(
      "Board nope not found",
    );
    expect(JSON.parse((await cli.run(["wait", "--timeout", "0", "--json"])).out)).toEqual({ items: [], nextSeq: 1 });

    const txt = cli.file("notes.txt", "hello");
    const uploaded = JSON.parse((await cli.run(["upload", txt])).out);
    expect(uploaded).toMatchObject({ url: `/a/${uploaded.id}.txt`, contentType: "text/plain", bytes: 5 });
    expect(readFileSync(join(cli.env.DESK_BOARD_DIR, "assets", `${uploaded.id}.txt`), "utf8")).toBe("hello");
    expect(JSON.parse((await cli.run(["asset-url", txt])).out)).toEqual({
      id: uploaded.id,
      url: uploaded.url,
      sha256: uploaded.sha256,
    });
    const typed = JSON.parse((await cli.run(["upload", txt, "--type", "text/csv"])).out);
    expect(typed.url).toBe(`/a/${uploaded.id}.csv`);
    expect(JSON.parse((await cli.run(["asset-url", txt, "--type", "text/csv"])).out).url).toBe(typed.url);

    const odd = cli.file("page.html", "<p>");
    expect((await cli.run(["upload", odd])).err).toContain("unsupported asset type ''");
    expect((await cli.run(["asset-url", odd])).err).toContain("unsupported asset type ''; pass --type <mime>");
    expect((await cli.run(["upload"])).err).toContain("Usage: draugh upload <file> [--type mime]");
    expect((await cli.run(["asset-url"])).err).toContain("Usage: draugh asset-url <file> [--type mime]");
    expect((await cli.run(["version"])).out).toBe("draugh 0.1.0");
    expect((await cli.run(["--version"])).out).toBe("draugh 0.1.0");
  });

  it("put reads stdin for '-' and defaults its kind to md", async () => {
    const cli = makeCli();
    const stdin = new PassThrough();
    stdin.end("# from stdin");
    const put = JSON.parse((await cli.run(["put", "piped", "-", "-m", "piped in"], { stdin })).out);
    expect(put).toMatchObject({ id: "piped", kind: "md" });
    expect((await cli.run(["read", "piped"])).out).toContain("# from stdin");
  });
});
