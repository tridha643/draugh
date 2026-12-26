import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { publish } from "./projections-card.mjs";
import { projections } from "./projections-runner.mjs";

vi.mock("node:child_process", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("node:fs", async (original) => {
  const fs = await original();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));
vi.mock("./projections-card.mjs", () => ({ publish: vi.fn() }));

const ids = ["--board", "b", "--card", "c"];
const repo = [...ids, "--repo", ".", "--projection", "deps"];
const watch = [...repo, "--watch"];
const missing = Object.assign(Error("missing runner"), { code: "ENOENT" });
const init = { protocol: 1, mode: "repository", trusted: false };
const changes = { generation: 1, complete: true };
const definition = { policies: [{ id: "other", requiresTrust: true }, { id: "deps" }] };
const started = { id: "job/1" };
const doc = {
  format: "projections.comparison",
  version: 0,
  after: { provenance: { execution: { tree: "tip" }, definitionDigest: "def" } },
};
const done = { status: "completed", comparison: doc };
const identity = { tree: "tip", definitionDigest: "def" };

beforeEach(() => {
  vi.stubEnv("DRAUGH_TOKEN", "private");
  vi.stubEnv("DRAUGH_EXE_DEV_TOKEN", "private");
  vi.stubEnv("DRAUGH_URL", "");
  vi.stubEnv("PROJECTIONS_BIN", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  spawn.mockImplementation(() => {
    throw missing;
  });
  wait.mockImplementation(() => {
    if (wait.mock.calls.length > 3) throw Error("Runner did not stop polling");
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

// Script the other end of the stdio connection. The client still writes JSON-RPC
// and reads newline-delimited messages, including unsolicited changes.
function runner(...replies) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new EventEmitter(),
    stdout: new PassThrough(),
    kill: vi.fn(),
    requests: [],
    send(message) {
      this.stdout.write(JSON.stringify(message) + "\n");
    },
  });
  child.stdin.write = (line) => {
    expect(line.endsWith("\n")).toBe(true);
    const request = JSON.parse(line);
    child.requests.push(request);
    const reply = replies.shift();
    if (!reply) throw Error("Unexpected request: " + line);
    if (typeof reply === "function") return reply(child, request.id);
    const result = request.method === "initialize" ? reply : { status: 200, body: reply };
    child.send({ id: request.id, result });
  };
  spawn.mockReturnValueOnce(child);
  return child;
}

function file(body = doc) {
  const dir = mkdtempSync(join(tmpdir(), "draugh-import-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "comparison.json");
  writeFileSync(path, JSON.stringify(body));
  return [...ids, "--file", path];
}

test("help lists both modes and does not open a repository or touch a Board", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await projections(["--help"]);
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/--file.*\n.*--repo.*--watch/));
  expect(spawn).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

test.each(
  [
    [],
    ["--board", "b", "--file", "f"],
    ["--card", "c", "--file", "f"],
    ["--board", "_b", "--card", "c", "--file", "f"],
    ["--board", "b", "--card", "c!", "--file", "f"],
    [...ids, "--repo", "."],
    [...ids, "--projection", "deps"],
    [...ids, "--file", "f", "--repo", "."],
    [...ids, "--file", "f", "--watch"],
    [...ids, "--file", "f", "--projection", "deps"],
  ].map((args) => [args]),
)("rejects ambiguous sources or invalid Board and Card ids %j", async (args) => {
  await expect(projections(args)).rejects.toThrow("draugh projections --board");
  expect(spawn).not.toHaveBeenCalled();
});

test.each([
  "http://remote.invalid",
  "ftp://localhost",
  "https://u@remote.invalid",
  "https://:p@remote.invalid",
  "https://remote.invalid/?q=1",
  "https://remote.invalid/#hash",
])("rejects unsafe Board URL %s before starting the runner", async (url) => {
  await expect(projections([...repo, "--url", url])).rejects.toThrow("loopback or HTTPS");
  expect(spawn).not.toHaveBeenCalled();
});

test.each(["http://localhost:12", "http://[::1]:123", "https://remote.invalid/prefix"])(
  "validates saved bytes before publishing to %s, without forwarding Board credentials",
  async (url) => {
    vi.stubEnv("DRAUGH_URL", url + "/");
    vi.stubEnv("PROJECTIONS_BIN", "/local/projections");
    spawnSync.mockReturnValue({ status: 0 });
    await projections(file());
    const [bin, args, options] = spawnSync.mock.calls[0];
    expect(bin).toBe("/local/projections");
    expect(args).toEqual(["validate", "-", "--quiet"]);
    expect(options).toMatchObject({ encoding: "utf8", timeout: 30000 });
    expect(options.input.toString()).toBe(JSON.stringify(doc));
    expect(options.env).not.toHaveProperty("DRAUGH_TOKEN");
    expect(options.env).not.toHaveProperty("DRAUGH_EXE_DEV_TOKEN");
    expect(process.env.DRAUGH_TOKEN).toBe("private");
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ url }), doc);
  },
);

test.each([null, { format: "other", version: 0 }, { ...doc, version: 1 }])(
  "declines unsupported saved documents %j before invoking validate",
  async (body) => {
    await expect(projections(file(body))).rejects.toThrow("Expected projections.comparison version 0");
    expect(spawnSync).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  },
);

test("accepts exactly 16 MiB and rejects larger comparisons before validation", async () => {
  const args = file();
  const size = 16 * 1024 * 1024;
  writeFileSync(args.at(-1), JSON.stringify(doc).padEnd(size));
  spawnSync.mockReturnValue({ status: 0 });
  await projections(args);
  expect(spawnSync.mock.calls[0][2].input.length).toBe(size);
  truncateSync(args.at(-1), size + 1);
  await expect(projections(args)).rejects.toThrow("Comparison exceeds the 16 MiB asset limit");
  expect(spawnSync).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
});

test("reads a comparison from standard input", async () => {
  spawnSync.mockReturnValue({ status: 0 });
  readFileSync.mockReturnValueOnce(Buffer.from(JSON.stringify(doc)));
  await projections([...ids, "--file", "-"]);
  expect(readFileSync).toHaveBeenLastCalledWith(0);
  expect(publish).toHaveBeenCalledWith(expect.anything(), doc);
});

test("surfaces startup errors and diagnostics from the saved comparison validator", async () => {
  const args = file();
  spawnSync.mockReturnValueOnce({ error: missing }).mockReturnValueOnce({ status: 1, stderr: "bad digest\n" });
  await expect(projections(args)).rejects.toBe(missing);
  await expect(projections(args)).rejects.toThrow("Invalid saved comparison: bad digest");
  expect(publish).not.toHaveBeenCalled();
});

test("draws the page from the comparison with the CLI and removes its temporary files", async () => {
  let dir;
  spawnSync.mockReturnValueOnce({ status: 0 }).mockImplementationOnce((bin, args, options) => {
    expect(bin).toBe("projections");
    expect(args).toEqual(["show", "--from", expect.any(String), "--pr-artifact", expect.any(String)]);
    expect(options.env).not.toHaveProperty("DRAUGH_TOKEN");
    expect(JSON.parse(readFileSync(args[2], "utf8"))).toEqual(doc);
    expect(options).toMatchObject({ encoding: "utf8", timeout: 60000, stdio: ["ignore", "ignore", "pipe"] });
    dir = dirname(args[4]);
    expect(basename(dir)).toMatch(/^draugh-projection-/);
    writeFileSync(args[4], "<p>page</p>");
    return { status: 0 };
  });
  await projections(file());
  const { draw } = publish.mock.calls[0][0];
  expect(draw(doc)).toBe("<p>page</p>");
  expect(existsSync(dir)).toBe(false);
  spawnSync.mockReturnValueOnce({ error: missing }).mockReturnValueOnce({ status: 2, stderr: "unexpected argument\n" });
  expect(() => draw(doc)).toThrow(missing);
  expect(() => draw(doc)).toThrow("Projections could not draw the page: unexpected argument");
});

test("uses untrusted stdio, polls the job and verifies the working tree before publishing", async () => {
  vi.useFakeTimers();
  const child = runner(
    init,
    changes,
    definition,
    started,
    { status: "pending" },
    { status: "queued" },
    { status: "running" },
    done,
    identity,
  );
  await projections(repo);
  const [bin, args, options] = spawn.mock.calls[0];
  expect(bin).toBe("projections");
  expect(args).toEqual(["serve", "--stdio", "-C", realpathSync(".")]);
  expect(options.stdio).toEqual(["pipe", "pipe", "inherit"]);
  expect(options.env).not.toHaveProperty("DRAUGH_TOKEN");
    expect(options.env).not.toHaveProperty("DRAUGH_EXE_DEV_TOKEN");
  expect(child.requests[0]).toEqual({ jsonrpc: "2.0", id: 1, method: "initialize" });
  expect(child.requests.slice(1)).toEqual(
    [
      { method: "GET", path: "/api/changes?since=0" },
      { method: "GET", path: "/api/definitions?ref=working-tree" },
      { method: "POST", path: "/api/jobs", body: { projectionId: "deps", before: "HEAD", after: "working-tree" } },
      ...Array(4).fill({ method: "GET", path: "/api/jobs/job%2F1" }),
      { method: "GET", path: "/api/identity?projection=deps" },
    ].map((params, i) => ({ jsonrpc: "2.0", method: "request", id: i + 2, params })),
  );
  expect(wait.mock.calls).toEqual([[200], [200], [200]]);
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ url: "http://127.0.0.1:4242" }),
    doc,
    expect.any(Function),
  );
  expect(child.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test("skips a complete heartbeat, refreshes an incomplete one and honors explicit revisions", async () => {
  const child = runner(
    init,
    { generation: 0, complete: true },
    { generation: 0, complete: false },
    definition,
    started,
    done,
  );
  await projections([...repo, "--before", "v1", "--after", "v2"]);
  expect(child.requests.slice(1, 3).map((r) => r.params.path)).toEqual([
    "/api/changes?since=0",
    "/api/changes?since=0",
  ]);
  expect(child.requests[4].params.body).toEqual({ projectionId: "deps", before: "v1", after: "v2" });
  expect(publish).toHaveBeenCalledOnce();
});

test.each([{ protocol: 2 }, { mode: "artifact" }, { trusted: true }])(
  "refuses unsafe service configuration %j",
  async (mode) => {
    const child = runner({ ...init, ...mode });
    await expect(projections(repo)).rejects.toThrow("Expected untrusted repository mode and protocol 1");
    expect(child.requests).toHaveLength(1);
    expect(child.kill).toHaveBeenCalledOnce();
  },
);

test.each([
  [[], "Unknown projection deps"],
  [[{ id: "deps", requiresTrust: true }], "requires repository execution"],
])("never starts a job without a permitted definition %j", async (policies, reason) => {
  const child = runner(init, changes, { policies });
  await expect(projections(repo)).rejects.toThrow(reason);
  expect(child.requests).toHaveLength(3);
  expect(publish).not.toHaveBeenCalled();
});

test.each([
  [{ status: "failed", diagnostics: ["bad manifest"] }, 'Comparison failed: ["bad manifest"]'],
  [{ status: "completed" }, "Expected projections.comparison version 0"],
])("rejects failed or malformed job results %j", async (result, reason) => {
  runner(init, changes, definition, started, result);
  await expect(projections(repo)).rejects.toThrow(reason);
  expect(publish).not.toHaveBeenCalled();
});

test.each([{ tree: "old" }, { definitionDigest: "old" }])("rejects stale identity %j", async (stale) => {
  runner(init, changes, definition, started, done, { ...identity, ...stale });
  await expect(projections(repo)).rejects.toThrow("Working tree changed during comparison");
  expect(publish).not.toHaveBeenCalled();
});

test("ignores obsolete replies and discards a comparison invalidated during the final poll", async () => {
  const child = runner(
    init,
    changes,
    definition,
    started,
    (proc, id) => {
      proc.send({ id: id - 1, error: { message: "late" } });
      proc.send({ method: "changes", params: { generation: 8 } });
      proc.send({ id, result: { status: 200, body: done } });
    },
    { generation: 8, complete: false },
    definition,
    started,
    done,
    identity,
  );
  await projections(repo);
  expect(child.requests[5].params.path).toBe("/api/changes?since=1");
  expect(publish).toHaveBeenCalledOnce();
});

test.each([
  [
    (proc, id) => proc.send({ id, result: { status: 503, body: "busy" } }),
    'Projections /api/changes?since=0 returned 503: "busy"',
  ],
  [(proc) => proc.emit("exit"), "Projections exited"],
  [(proc) => proc.emit("error", Error("runner failure")), "runner failure"],
  [(proc) => proc.stdin.emit("error", Error("broken pipe")), "broken pipe"],
  [(proc) => proc.stdout.write("not json\n"), SyntaxError],
  [(proc, id) => proc.send({ id, error: { message: "rpc failed" } }), "rpc failed"],
  [
    (proc, id) => proc.send({ id, result: { status: 400, body: "bad request" } }),
    'Projections /api/changes?since=0 returned 400: "bad request"',
  ],
])("reports transport and protocol errors and stops the subprocess (%s)", async (fail, reason) => {
  const child = runner(init, fail);
  // Without listeners EventEmitter throws synchronously inside the test writer.
  // A real subprocess instead reports asynchronous errors, even between RPCs.
  const result = projections(repo);
  expect(child.listenerCount("error")).toBeGreaterThan(0);
  expect(child.stdin.listenerCount("error")).toBeGreaterThan(0);
  await expect(result).rejects.toThrow(reason);
  expect(child.kill).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
});

test("times out a stalled runner and closes it", async () => {
  vi.useFakeTimers();
  const child = runner(() => {});
  const rejection = expect(projections(repo)).rejects.toThrow("Projections timed out");
  await vi.advanceTimersByTimeAsync(35000);
  await rejection;
  expect(child.kill).toHaveBeenCalledOnce();
});

test("watch marks the previous result stale if the runner exits between requests, then reconnects", async () => {
  const child = runner(init, changes, definition, started, done, identity);
  publish.mockImplementationOnce(() => child.emit("exit"));
  await expect(projections(watch)).rejects.toBe(missing);
  expect(console.error).toHaveBeenCalledWith("Projections exited", "Retrying in 5 seconds.");
  expect(wait.mock.calls).toEqual([[5000]]);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls.map(([, value]) => value)).toEqual([doc, null]);
});

test("watch continues past a successful publication and skips idle long polls", async () => {
  const child = runner(init, changes, definition, started, done, identity, changes, (proc) => proc.emit("exit"));
  publish.mockImplementationOnce(() =>
    child.send({ id: child.requests.at(-1).id, result: { status: 200, body: identity } }),
  );
  await expect(projections(watch)).rejects.toBe(missing);
  expect(child.requests.slice(-2).map(({ params }) => params.path)).toEqual([
    "/api/changes?since=1",
    "/api/changes?since=1",
  ]);
  expect(publish.mock.calls.map(([, value]) => value)).toEqual([doc, null]);
});

test.each([{ cause: Error("offline") }, { name: "TimeoutError" }, { status: 409 }, { status: 500 }, { status: 503 }])(
  "watch retries after transient Board failure %j",
  async (error) => {
    runner((proc) => proc.emit("exit"));
    publish.mockRejectedValueOnce(error);
    await expect(projections(watch)).rejects.toBe(missing);
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ watch: true }), null);
    expect(wait.mock.calls).toEqual([[5000]]);
    expect(spawn).toHaveBeenCalledTimes(2);
  },
);

test("watch stops immediately on permanent Board failure or a missing binary", async () => {
  const denied = Object.assign(Error("unauthorized"), { status: 401 });
  runner((proc) => proc.emit("exit"));
  publish.mockRejectedValueOnce(denied);
  await expect(projections(watch)).rejects.toBe(denied);
  await expect(projections(watch)).rejects.toBe(missing);
  expect(publish).toHaveBeenCalledOnce();
  expect(wait).not.toHaveBeenCalled();
});

test("the CLI reads process arguments and prints usage on a malformed command", async () => {
  const { argv, exitCode } = process;
  try {
    process.argv = ["node", "scripts/projections.mjs", "--invalid"];
    await import("./projections.mjs");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("--invalid"));
    expect(process.exitCode).toBe(1);
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
  }
});
