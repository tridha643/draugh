import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startCli } from "../main.ts";

const url = "https://example.org";
const board = { id: "demo", name: "Demo", settled: false, generation: "a" };
const workspace = () => Response.json({ boards: [board] });
const receipt = () => Response.json({ seq: 1, count: 1, markIds: ["m1"] });
const started = 1700000000000;
const replies: Response[] = [];
const requests: RequestInit[] = [];
let respond: (init: RequestInit) => Response;
let wait: (ms?: number) => Promise<void>;
const fetchImpl: typeof fetch = async (_input, init = {}) => {
  requests.push(init);
  return replies.shift() ?? respond(init);
};
const log = vi.fn();
const error = vi.fn();
let home: string;
let folder: string;
let abort: AbortController;
const args = () => ["connect", "--url", url, "--board", "demo", "--folder", folder];
const run = (argv = [...args(), "--once"]) =>
  startCli(["relay", ...argv], {
    home,
    env: {},
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(2000)]),
    log,
    error,
    fetchImpl,
    wait,
  });
const capture = (id: string, createdAtMs = started, count = 1, retry = false) => {
  const dir = join(folder, id + ".hexannotation");
  mkdirSync(dir, { recursive: true });
  const annotation = {
    version: 1,
    id,
    createdAtMs,
    target: { mode: "window", windowTitle: "Demo · Draugh" },
    events: [],
    transcript: retry ? { text: "", missing: { reason: "Downloading", retry } } : { text: "test" },
    marks: Array.from({ length: count }, (_, i) => ({ id: String(i), description: "arrow" })),
    keyframes: [],
    contactSheet: "contact-sheet.png",
  };
  writeFileSync(join(dir, "annotation.json"), JSON.stringify({ formatVersion: 1, annotation }));
  writeFileSync(
    join(dir, annotation.contactSheet),
    Buffer.from("89504e470d0a1a0a" + "00".repeat(25) + "0000000049454e44ae426082", "hex"),
  );
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(started);
  requests.length = 0;
  replies.length = 0;
  home = mkdtempSync(join(tmpdir(), "hex-relay-"));
  folder = join(home, "captures");
  mkdirSync(folder);
  abort = new AbortController();
  wait = async () => {
    throw new Error("unexpected delay");
  };
  respond = (init) => (init.body ? receipt() : workspace());
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

it("requires connect, a folder, a valid Board ID and a bare HTTPS origin", async () => {
  const valid = args();
  for (const argv of [
    ["con", "nect", ...valid.slice(1)],
    ["start", ...valid.slice(1)],
    valid.slice(0, -2),
    [...follow(), "--board=demo"],
    [...follow(), "--bord", "demo"],
    valid.map((s) => (s === "demo" ? "!" : s)),
    ...["invalid", "http://example.org", url + "/path"].map((base) => valid.map((s) => (s === url ? base : s))),
  ]) {
    expect(await run([...argv, "--once"])).toBe(1);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining("Usage: draugh relay"));
  }
  expect(requests).toHaveLength(0);
});

it("excludes old bundles, accepts the pairing instant and remembers it on restart", async () => {
  capture("past", started - 1);
  capture("present");
  writeFileSync(join(folder, "file.hexannotation"), "");
  expect(await run()).toBe(0);
  expect(log).toHaveBeenCalledWith(`Watching ${folder} for Demo · Draugh (demo)`);
  expect(log).toHaveBeenCalledWith("Sent 1 Mark to demo");
  expect(error).not.toHaveBeenCalled();
  expect(existsSync(join(home, ".local", "state", "draugh", "hex.sqlite"))).toBe(true);
  const posts = () => requests.filter((init) => init.body);
  expect(posts()).toHaveLength(1);
  expect(posts()[0]?.body).toContain('"id":"present"');
  expect(new Headers(posts()[0]?.headers).get("content-type")).toBe("application/json");
  vi.setSystemTime(started + 100);
  capture("waiting", started + 10, 2);
  expect(await run()).toBe(0);
  expect(posts()).toHaveLength(2);
  expect(log).toHaveBeenCalledWith("Sent 2 Marks to demo");
});

it("holds without sending if the paired Board disappears, changes name or is replaced", async () => {
  capture("held");
  for (const boards of [[], [{ ...board, name: "Changed" }], [{ ...board, generation: "b" }]]) {
    replies.push(workspace(), Response.json({ boards }));
    expect(await run()).toBe(1);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining("Board changed, settled or ambiguous"));
  }
  expect(requests).toHaveLength(6);
});

it("requires a successful workspace response and a delivery receipt", async () => {
  capture("held");
  replies.push(Response.json({ boards: [board] }, { status: 401 }));
  expect(await run()).toBe(1);
  expect(error).toHaveBeenLastCalledWith("Workspace HTTP 401");
  for (const status of [408, 429, 500, 503, 200, 413]) {
    replies.push(workspace(), workspace(), Response.json({}, { status }));
    expect(await run()).toBe(1);
    const reason =
      status === 413 ? "Held locally. Draugh HTTP 413" : status === 200 ? "Missing receipt" : "Retry delivery";
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining(reason));
  }
  expect(await run()).toBe(0);
});

it("backs off through ambiguity and a transient error, then skips completed or rejected packages", async () => {
  capture("sent");
  capture("rejected");
  mkdirSync(join(folder, "partial.hexannotation"));
  const delays: number[] = [];
  const uploads: string[] = [];
  replies.push(Response.json({ boards: [] }), workspace(), new Response(null, { status: 503 }));
  respond = (init) => {
    if (!init?.body) return workspace();
    const { id } = JSON.parse(String(init.body));
    uploads.push(id);
    return id === "sent" ? receipt() : new Response(null, { status: 413 });
  };
  wait = (ms) => {
    delays.push(Number(ms));
    if (delays.length === 3) writeFileSync(join(folder, "sent.hexannotation", "annotation.json"), "{");
    if (delays.length === 4) abort.abort();
    if (delays.length > 4) throw new Error("ignored stop");
    return Promise.resolve();
  };
  expect(await run(args())).toBe(0);
  expect(delays).toEqual([2000, 4000, 1000, 1000]);
  expect(uploads.sort()).toEqual(["rejected", "sent"]);
  expect(log).toHaveBeenCalledTimes(2);
  const errors = error.mock.calls.map(([line]) => line);
  expect(errors).toHaveLength(4);
  expect(errors[0]).toContain("Board missing, settled or name ambiguous");
  expect(errors).toContainEqual(expect.stringContaining("Check the connection and human access"));
  expect(errors).toContainEqual(expect.stringContaining("Waiting for a complete Hex manifest"));
  expect(errors).toContainEqual(expect.stringContaining("Draugh HTTP 413"));
});

it("waits for Hex to replace a pending transcript before sending", async () => {
  capture("pending", started, 1, true);
  expect(await run()).toBe(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Waiting for Hex to finish transcription"));
  expect(requests).toHaveLength(1);
  capture("pending");
  expect(await run()).toBe(0);
  expect(requests.at(-1)?.body).toContain('"transcript":"test"');
});

it("stops a stale relay during upload preparation and retries its claim only on the original host", async () => {
  capture("queued");
  const other = [...args(), "--once"].map((s) => (s === url ? "https://second.example" : s));
  let reads = 0;
  let ticks = 0;
  const result = await startCli(["relay", ...args()], {
    home,
    env: {},
    signal: abort.signal,
    log,
    error,
    fetchImpl: async (_, init) => {
      if (init?.body) throw new Error("unexpected upload");
      if (++reads === 2) {
        vi.setSystemTime(started + 1);
        expect(await run(other)).toBe(0);
      }
      return workspace();
    },
    wait: async () => {
      if (++ticks === 2) abort.abort();
    },
  });
  expect(result).toBe(0);
  expect(reads).toBe(2);
  expect(error).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenNthCalledWith(1, "Held locally. Folder paired with another destination.");
  expect(error).toHaveBeenNthCalledWith(2, "Held locally. Folder paired with another destination.");
  expect(requests).toHaveLength(1);
  vi.setSystemTime(started + 2);
  expect(await run()).toBe(0);
  expect(requests.at(-1)?.body).toContain('"id":"queued"');
});

const follow = () => ["connect", "--url", url, "--folder", folder];
const otherBoard = { id: "ideas", name: "Ideas", settled: false, generation: "b" };
const annotate = (id: string, title: string, extra = {}) => {
  capture(id);
  const path = join(folder, id + ".hexannotation", "annotation.json");
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  Object.assign(pkg.annotation, { target: { mode: "window", windowTitle: title + " · Draugh" } }, extra);
  writeFileSync(path, JSON.stringify(pkg));
};

it("follows two accessible Boards in one process and holds a mixed sheet and a display without a window list", async () => {
  annotate("first", "Demo");
  const sent: string[] = [];
  let lookups = 0;
  let tick = 0;
  const result = await startCli(["relay", ...follow()], {
    home,
    env: {},
    signal: abort.signal,
    log,
    error,
    fetchImpl: async (input, init) => {
      if (!init?.body) {
        lookups++;
        return Response.json({ boards: tick ? [board, otherBoard] : [board] });
      }
      const body = JSON.parse(String(init.body));
      sent.push([input, body.id, body.boardName, body.generation].join(" "));
      return receipt();
    },
    wait: async () => {
      if (++tick === 1) {
        annotate("second", "(2) Ideas");
        annotate("mixed", "Demo", { events: [{ kind: "app_change", t: 200, window_title: "Ideas · Draugh" }] });
        annotate("unsupported", "Demo", { target: { mode: "display" } });
      }
      if (tick === 3) abort.abort();
    },
  });
  expect(result).toBe(0);
  expect(lookups).toBe(6);
  expect(sent).toEqual([
    url + "/v1/feedback/hex?board=demo first Demo a",
    url + "/v1/feedback/hex?board=ideas second Ideas b",
  ]);
  expect(log).toHaveBeenCalledWith("Watching " + folder + " for accessible Draugh Boards");
  expect(error).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("A shared sheet cannot be split"));
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Linux display routing is unsupported"));
});

it("never redirects a lost receipt to a recreated Board or a newly unambiguous title", async () => {
  const once = [...follow(), "--once"];
  annotate("demo", "Demo");
  replies.push(workspace(), workspace(), new Response(null, { status: 503 }));
  expect(await run(once)).toBe(1);
  const current = { ...board, generation: "recreated" };
  respond = () => Response.json({ boards: [current] });
  expect(await run(once)).toBe(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Original Board unavailable or ambiguous"));
  annotate("conflict", "Ideas");
  respond = () => Response.json({ boards: [current, otherBoard, { ...board, name: "(1) Ideas" }] });
  expect(await run(once)).toBe(1);
  respond = () => Response.json({ boards: [current, otherBoard] });
  expect(await run(once)).toBe(1);
  expect(requests.filter((r) => r.body)).toHaveLength(1);
});

it("lists pending packages and clears them when Hex finishes, including in the same process", async () => {
  capture("late", started, 1, true);
  let ticks = 0;
  wait = async () => {
    if (++ticks === 1) {
      await run(["held"]);
      capture("late");
    } else abort.abort();
  };
  expect(await run(args())).toBe(0);
  expect(log).toHaveBeenCalledWith(
    JSON.stringify([{ name: "late.hexannotation", reason: "Waiting for Hex to finish transcription" }], null, 2),
  );
  expect(requests.filter((r) => r.body)).toHaveLength(1);
  expect(await run(["held"])).toBe(0);
  expect(log).toHaveBeenLastCalledWith("[]");
});

it("requires consistent display records and an accessible Board", async () => {
  annotate("screen", "Demo", {
    target: { mode: "display", windowTitle: "Demo · Draugh" },
    windows: [{ windows: [{ title: "Demo · Draugh", frontmost: true }] }],
  });
  annotate("elsewhere", "Foreign");
  expect(await run([...follow(), "--once"])).toBe(1);
  expect(requests.filter((r) => r.body)).toHaveLength(1);
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining("elsewhere.hexannotation: Held locally. No single accessible Board"),
  );
  expect(await run(["held"])).toBe(0);
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining("elsewhere.hexannotation"));
});

it("retries a failed upload without blocking later Boards", async () => {
  annotate("a", "Demo");
  annotate("b", "Ideas");
  respond = (init) => {
    if (!init.body) return Response.json({ boards: [board, otherBoard] });
    return JSON.parse(String(init.body)).id === "a" ? new Response(null, { status: 503 }) : receipt();
  };
  expect(await run([...follow(), "--once"])).toBe(1);
  expect(log).toHaveBeenCalledWith("Sent 1 Mark to ideas");
  expect(await run(["held"])).toBe(0);
  expect(log).toHaveBeenLastCalledWith(
    JSON.stringify([{ name: "a.hexannotation", reason: "Waiting to retry delivery" }], null, 2),
  );
});
