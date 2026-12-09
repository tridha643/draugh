import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { LaunchctlResult } from "./adapters/daemon/launchd.ts";
import { parseCliArgs, start } from "./main.ts";

const LINT_FAILING_HTML = "<style>h1 { font-weight: 700; }</style><h1>Loud</h1>\n";

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

const tempDir = (): string => mkdtempSync(join(tmpdir(), "desk-main-"));

/** A fresh board dir per CLI; every `run` reuses it, as separate `desk` invocations would. */
const makeCli = (extraEnv: Record<string, string> = {}) => {
  const root = tempDir();
  const env = { DESK_BOARD_DIR: join(root, "board"), DESK_X_PROFILE_DIR: "", ...extraEnv };
  const run = async (argv: ReadonlyArray<string>, overrides: Parameters<typeof start>[1] = {}): Promise<Run> => {
    const out: Array<string> = [];
    const err: Array<string> = [];
    const code = await start(argv, {
      env,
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

/** A fetch that records each request and answers every one with `reply`. */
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

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

describe("main parseCliArgs", () => {
  it("keeps boolean flags valueless, gives value flags the next token, and maps -m to message", () => {
    const cli = parseCliArgs(["--", "m-0001", "--json", "fix", "--commit", "abc1234", "-m", "msg", "--threads", "123"]);
    expect(cli.pos).toEqual(["m-0001", "fix", "123"]);
    expect([...cli.booleans]).toEqual(["json", "threads"]);
    expect(Object.fromEntries(cli.values)).toEqual({ commit: "abc1234", message: "msg" });
  });

  it("records a trailing value flag with an empty value", () => {
    expect(parseCliArgs(["--since"]).values.get("since")).toBe("");
  });

  it("treats every boolean flag as valueless", () => {
    const flags = ["json", "open", "raw", "threads", "hook", "user", "shared", "dry-run"];
    const cli = parseCliArgs(flags.flatMap((flag) => [`--${flag}`, `after-${flag}`]));
    expect([...cli.booleans]).toEqual(flags);
    expect(cli.pos).toEqual(flags.map((flag) => `after-${flag}`));
    expect(cli.values.size).toBe(0);
  });
});

describe("main start", () => {
  it("prints usage for help (exit 0) and for unknown commands (exit 1)", async () => {
    const cli = makeCli();
    const help = await cli.run([]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("Usage: draugh <command>");
    const unknown = await cli.run(["frobnicate"]);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("watch [--since seq]");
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
    expect(results[2]?.err).toContain("Usage: draugh put <card-id> <file>");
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

  it("ingest reports invalid X refs as a bad request without touching the network", async () => {
    const res = await makeCli().run(["ingest", "not-a-url", "--threads"]);
    expect(res.code).toBe(1);
    expect(JSON.parse(res.err)).toMatchObject({ error: { code: "bad_request" } });
  });

  it("ingest hydrates through the injected fetch and places an x-post card", async () => {
    const fetchImpl = async (): Promise<Response> =>
      Response.json({
        code: 200,
        tweet: {
          id: "1234567890",
          url: "https://x.com/alice/status/1234567890",
          text: "hello desk",
          author: { screen_name: "alice", name: "Alice" },
          created_at: "Wed Jan 15 10:00:00 +0000 2026",
        },
      });
    const res = await makeCli().run(["ingest", "1234567890"], { fetchImpl });
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out).cards).toEqual([expect.objectContaining({ kind: "x-post" })]);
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
    const cli = makeCli();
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

describe("main mcp", () => {
  it("answers newline-delimited JSON-RPC on stdio as the local agent until stdin ends", async () => {
    const cli = makeCli();
    await cli.run(["test"]);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const lines: Array<{ id: number; result: { structuredContent?: unknown; tools?: unknown } }> = [];
    const answered = new Promise<void>((done) => {
      let buffer = "";
      stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const parts = buffer.split("\n");
        buffer = parts.pop() ?? "";
        lines.push(...parts.map((line) => JSON.parse(line)));
        if (lines.length === 2) done();
      });
    });
    const running = cli.run(["mcp"], { stdin, stdout });
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "board_snapshot", arguments: {} } })}\n`,
    );
    await answered;
    stdin.end();
    expect((await running).code).toBe(0);
    const byId = new Map(lines.map((line) => [line.id, line.result]));
    expect(byId.get(1)?.tools).toHaveLength(22);
    expect(byId.get(2)?.structuredContent).toMatchObject({ cards: [expect.objectContaining({ id: "welcome" })] });
  });
});

describe("main serve, enroll, auth, ack, watch", () => {
  it("serves API, web UI, and sandbox together, enrolls an agent, then acks and watches the mark it made", async () => {
    const webDist = tempDir();
    writeFileSync(join(webDist, "index.html"), "<!doctype html><title>Draugh UI</title>");
    const [port, sandboxPort] = [await freePort(), await freePort()];
    const cli = makeCli({
      DESK_PORT: String(port),
      DESK_SANDBOX_PORT: String(sandboxPort),
      DESK_WEB_DIST_DIR: webDist,
    });
    await cli.run(["test"]);

    const seen: Record<string, unknown> = {};
    const served = await cli.run(["serve"], {
      untilShutdown: async ({ api, sandbox }) => {
        seen["urls"] = { api, sandbox };
        seen["health"] = await (await fetch(`${api}/health`)).json();
        seen["llms"] = (await fetch(`${api}/llms.txt`)).status;
        seen["ui"] = await (await fetch(`${api}/`)).text();
        seen["sandbox"] = await (await fetch(`${sandbox}/s/welcome?rev=1&palette=black`)).text();
        seen["staleRev"] = (await fetch(`${sandbox}/s/welcome?rev=99`)).status;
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
        seen["sideCard"] = await (await fetch(`${sandbox}/s/note?board=side`)).text();
        seen["kittedCard"] = await (await fetch(`${sandbox}/s/kitted?board=side`)).text();
        seen["sideOnMain"] = (await fetch(`${sandbox}/s/note`)).status;
        seen["unknownBoard"] = (await fetch(`${sandbox}/s/welcome?board=nope`)).status;

        let approve: Promise<Run> | null = null;
        const enrolled = await cli.run(["enroll", "bot@vps", "--url", `${api}/`], {
          error: (line) => {
            const code = /approve code (\S+):/.exec(line)?.[1] ?? "";
            approve = cli.run(["auth", "approve", code, "--url", api, "--scopes", "read,write"]);
          },
        });
        seen["approve"] = await approve;
        seen["enrolled"] = enrolled;
        const transcript = cli.file("session-1.jsonl", TRANSCRIPT);
        seen["traceSync"] = await cli.run(["trace-sync", transcript, "--board", "side"]);
        seen["traceToken"] = await cli.run(["trace-sync", transcript, "--url", `${api}/`, "--token", enrolled.out]);
        seen["traceBadToken"] = await cli.run(["trace-sync", transcript, "--token", "nope"]);
        seen["traceHook"] = await cli.run(["trace-sync", "--hook", "--board", "side"], {
          stdin: Readable.from([JSON.stringify({ transcript_path: transcript, cwd: "/elsewhere" })]),
        });
        seen["sideTrace"] = await (await fetch(`${api}/v1/trace?board=side`)).json();
        seen["mainTrace"] = await (await fetch(`${api}/v1/trace`)).json();
        seen["list"] = await cli.run(["auth", "list"]);
        seen["revoke"] = await cli.run(["auth", "revoke", "bot@vps"]);
        seen["badAuth"] = await cli.run(["auth", "approve", "WRONG-CODE"]);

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
      },
    });
    expect(served.code).toBe(0);

    expect(seen["urls"]).toEqual({
      api: `http://127.0.0.1:${port}`,
      sandbox: `http://127.0.0.1:${sandboxPort}`,
    });
    expect(seen["health"]).toMatchObject({ status: "ok", seq: 1, heldConnections: 0 });
    expect(seen["llms"]).toBe(200);
    expect(seen["ui"]).toContain("<title>Draugh UI</title>");
    expect(seen["sandbox"]).toContain("Draugh is connected");
    expect(seen["staleRev"]).toBe(404);
    expect(seen["sideCard"]).toContain("side note");
    expect(seen["kittedCard"]).toContain('<style id="desk-kits">');
    expect(seen["sideOnMain"]).toBe(404);
    expect(seen["unknownBoard"]).toBe(404);

    expect(seen["approve"]).toMatchObject({ code: 0 });
    const enrolled = seen["enrolled"] as Run;
    expect(enrolled.code).toBe(0);
    expect(enrolled.out).toMatch(/^\S{16,}$/);
    expect(JSON.parse((seen["list"] as Run).out).grants).toEqual([
      expect.objectContaining({ instance: "bot@vps", scopes: ["read", "write"] }),
    ]);
    expect(JSON.parse((seen["revoke"] as Run).out)).toEqual({ revoked: true });
    expect((seen["badAuth"] as Run).code).toBe(1);
    expect((seen["badAuth"] as Run).err).toContain("not_found:");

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

    const stop = new AbortController();
    stop.abort();
    const watched = await cli.run(["watch", "--since", "0"], { signal: stop.signal });
    expect(JSON.parse(watched.out)).toMatchObject({ type: "mark.created", markId, instance: "local@loopback" });
  });

  it("fails enroll without a name@label or url, and on an expired enrollment", async () => {
    const cli = makeCli();
    expect((await cli.run(["enroll", "bot"])).err).toContain("Usage: draugh enroll <name@label> --url <draugh-url>");
    const fetchImpl = async (input: RequestInfo | URL): Promise<Response> =>
      String(input).endsWith("/auth/enroll")
        ? Response.json({ enrollmentId: "e1", userCode: "ABCD-EFGH", approveUrl: "http://desk/approve" })
        : Response.json({ status: "expired" });
    const expired = await cli.run(["enroll", "bot@vps", "--url", "http://desk.invalid"], { fetchImpl });
    expect(expired).toMatchObject({ code: 1 });
    expect(expired.err).toContain("Enrollment expired; run draugh enroll again.");
  });

  it("reports non-JSON HTTP failures by status and rejects unknown auth subcommands", async () => {
    const cli = makeCli();
    const headers: Array<HeadersInit | undefined> = [];
    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      headers.push(init?.headers);
      return new Response("boom", { status: 502 });
    };
    expect((await cli.run(["auth", "list", "--url", "http://desk.invalid"], { fetchImpl })).err).toBe("HTTP 502");
    expect(headers).toEqual([{}]);
    expect((await cli.run(["auth", "nuke"])).err).toContain("Usage: draugh auth list|approve <code>|revoke <instance>");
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
  const COMMAND = `"${process.execPath}" "${join(import.meta.dirname, "main.ts")}" trace-sync --hook`;
  const ENTRY = { hooks: [{ type: "command", command: COMMAND }] };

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

describe("main env flags", () => {
  it("rejects a wildcard --host before touching the board", async () => {
    const cli = makeCli();
    const res = await cli.run(["board", "--host", "0.0.0.0"]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("refusing wildcard bind host");
    expect(existsSync(cli.env.DESK_BOARD_DIR)).toBe(false);
  });

  it("keeps the board under DESK_BOARD_DIR", async () => {
    const cli = makeCli();
    mkdirSync(cli.env.DESK_BOARD_DIR, { recursive: true });
    await cli.run(["test"]);
    expect(existsSync(join(cli.env.DESK_BOARD_DIR, "cards"))).toBe(true);
  });
});
