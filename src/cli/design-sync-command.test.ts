import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished, describe, expect, it, vi } from "vitest";
import { humanCaller, iid } from "../../test/fakes.ts";
import { startDraugh } from "../../test/http.ts";
import { MAX_BODY_BYTES } from "../domain/limits.ts";
import { startCli } from "../main.ts";
import { describeError } from "./describe-error.ts";
import { readDesignFile } from "./design-folder.ts";

interface BoardCard {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly baseVersion: string;
  readonly rev: number;
}

const openFolder = async () => {
  const draugh = await startDraugh();
  onTestFinished(draugh.close);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "design-sync-")));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "designs");
  mkdirSync(root);
  const save = (path: string, text: string | Uint8Array): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const out: Array<string> = [];
  const err: Array<string> = [];
  const requests: Array<string> = [];
  const run = (args: ReadonlyArray<string>, overrides: Parameters<typeof startCli>[1] = {}): Promise<number> =>
    startCli(["design-sync", ...args], {
      env: { DRAUGH_URL: draugh.base, DESK_BOARD_DIR: join(home, "board") },
      home,
      cwd: home,
      designPollMs: 5,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      fetchImpl: (input, init) => {
        requests.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
        return fetch(input, init);
      },
      ...overrides,
    });
  const once = (overrides: Parameters<typeof startCli>[1] = {}): Promise<number> =>
    run(["designs", "--once"], overrides);
  const send = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const res = await fetch(`${draugh.base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(res.ok).toBe(true);
    return res;
  };
  const cards = async (): Promise<ReadonlyArray<BoardCard>> => {
    const { cards: listed } = (await (await send("GET", "/v1/board")).json()) as { cards: ReadonlyArray<BoardCard> };
    return Promise.all(
      listed.map(async ({ id }) => (await (await send("GET", `/v1/cards/${id}?raw=1`)).json()) as BoardCard),
    );
  };
  const contents = async (): Promise<ReadonlyArray<string>> => (await cards()).map(({ content }) => content);
  const only = async (): Promise<BoardCard> => {
    const all = await cards();
    expect(all).toHaveLength(1);
    return all[0]!;
  };
  const edit = async (content: string): Promise<void> => {
    const { id, baseVersion } = await only();
    await send("PUT", `/v1/cards/${id}`, { kind: "html", content, baseVersion, idempotencyKey: content });
  };
  const watch = () => {
    const stop = new AbortController();
    const done = run(["designs"], { signal: stop.signal });
    const end = async (): Promise<number> => {
      stop.abort();
      return done;
    };
    onTestFinished(async () => void (await end()));
    return end;
  };
  return { draugh, home, root, save, out, err, requests, run, once, send, cards, contents, only, edit, watch };
};

const eventually = (check: () => Promise<void> | void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });

describe("design-sync --once", () => {
  it("publishes each page with its shared styles and assets", async () => {
    const f = await openFolder();
    f.save("Check Out.html", `<title>Check out</title><link rel="stylesheet" href="shared.css"><img src="a.png">`);
    f.save("deep/日本.htm", `<link rel="stylesheet" href="../shared.css">`);
    f.save("shared.css", "p { color: red }");
    f.save("a.png", "png-bytes");
    expect(await f.once()).toBe(0);
    const [asset = ""] = (await f.contents()).flatMap((text) => /\/a\/[^"]+/.exec(text) ?? []);
    expect(await f.cards()).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^design-check-out-[0-9a-f]{12}$/),
        title: "Check out",
        content: `<title>Check out</title><style>p { color: red }</style><img src="${asset}">`,
      }),
      expect.objectContaining({
        id: expect.stringMatching(/^design-deep--[0-9a-f]{12}$/),
        title: "日本.htm",
        content: "<style>p { color: red }</style>",
      }),
    ]);
    expect(await (await f.send("GET", asset)).text()).toBe("png-bytes");
    expect(f.out).toEqual([
      expect.stringMatching(/^Check Out\.html: Card design-check-out-/),
      expect.stringMatching(/^deep\/日本\.htm: Card design-deep--/),
    ]);
  });

  it("sends nothing after a restart without changes, then revises the same Cards without uploading again", async () => {
    const f = await openFolder();
    f.save("a.html", `<link rel="stylesheet" href="shared.css"><img src="a.png">`);
    f.save("b.html", `<link rel="stylesheet" href="shared.css">`);
    f.save("shared.css", "red");
    f.save("a.png", "png-bytes");
    await f.once();
    const before = await f.cards();
    f.requests.length = 0;
    expect(await f.once()).toBe(0);
    expect(f.requests).toEqual([]);

    f.save("shared.css", "blue");
    expect(await f.once()).toBe(0);
    expect(f.requests.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(await f.cards()).toEqual(
      before.map(({ id, content }) => expect.objectContaining({ id, rev: 2, content: content.replace("red", "blue") })),
    );
    expect(f.err).toEqual([]);
  });

  it("keeps long names within the Card ID limit and gives lookalike names their own Cards", async () => {
    const f = await openFolder();
    f.save("a b.html", "1");
    f.save("a-b.html", "2");
    f.save(`${"x".repeat(120)}.html`, "3");
    f.save("v.html.old.html", "4");
    expect(await f.once()).toBe(0);
    expect(new Set(await f.contents())).toEqual(new Set(["1", "2", "3", "4"]));
    expect((await f.cards()).map(({ id }) => id)).toContainEqual(expect.stringMatching(/^design-v-html-old-/));
  });

  it("revises a long page that Card reads shorten", async () => {
    const f = await openFolder();
    f.save("a.html", "x".repeat(100_000));
    await f.once();
    f.save("a.html", "y".repeat(100_000));
    expect(await f.once()).toBe(0);
    expect((await f.only()).content).toBe("y".repeat(100_000));
  });

  it("keeps a renamed Card's title, and refuses to replace a body or a deletion it didn't write", async () => {
    const f = await openFolder();
    f.save("a.html", "<title>First</title>one");
    await f.once();
    const { id, content, baseVersion } = await f.only();
    await f.send("PUT", `/v1/cards/${id}`, { kind: "html", title: "Mine", content, baseVersion, idempotencyKey: "t" });
    f.save("a.html", "<title>First</title>two");
    expect(await f.once()).toBe(0);
    expect(await f.only()).toMatchObject({ title: "Mine", content: "<title>First</title>two" });

    await f.edit("theirs");
    expect(await f.once()).toBe(0);
    f.save("a.html", "three");
    const refusal = `a.html: not synced. Card ${id} was changed or deleted on the Board. Revert that Card, or rename the file`;
    expect(await f.once()).toBe(1);
    expect(f.err).toEqual([refusal]);
    expect((await f.only()).content).toBe("theirs");

    await f.edit("<title>First</title>two");
    expect(await f.once()).toBe(0);
    expect((await f.only()).content).toBe("three");

    await f.send("DELETE", `/v1/cards/${id}`);
    f.save("a.html", "four");
    expect(await f.once()).toBe(1);
    expect(f.err).toEqual([refusal, refusal]);
    expect(await f.cards()).toEqual([]);
  });

  it("refuses an unrelated Card with its ID, but takes over an identical one after losing its records", async () => {
    const f = await openFolder();
    f.save("a.html", "one");
    await f.once();
    const records = join(f.home, ".local/state/draugh/design-sync");
    expect(readdirSync(records)).toEqual([expect.stringMatching(/^[0-9a-f]{12}\.json$/)]);
    rmSync(records, { recursive: true });
    expect(await f.once()).toBe(0);
    f.save("a.html", "two");
    expect(await f.once()).toBe(0);
    expect(await f.only()).toMatchObject({ content: "two", rev: 2 });
    rmSync(records, { recursive: true });
    f.save("a.html", "three");
    expect(await f.once()).toBe(1);
    expect((await f.only()).content).toBe("two");
  });

  it("recognizes its own write after the reply was lost and the file changed again", async () => {
    const f = await openFolder();
    const loseReply: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (init?.method === "PUT") throw new Error("connection reset");
      return res;
    };
    f.save("a.html", "one");
    expect(await f.once({ fetchImpl: loseReply })).toBe(1);
    expect(f.err).toEqual(["a.html: not synced. connection reset"]);
    f.save("a.html", "two");
    expect(await f.once({ fetchImpl: loseReply })).toBe(1);
    f.save("a.html", "three");
    expect(await f.once()).toBe(0);
    expect(await f.only()).toMatchObject({ content: "three", rev: 3 });
  });

  it("retries a first write that never reached the Board", async () => {
    const f = await openFolder();
    f.save("a.html", "one");
    const offline: typeof fetch = async (input, init) => {
      if (init?.method === "PUT") throw new Error("offline");
      return fetch(input, init);
    };
    expect(await f.once({ fetchImpl: offline })).toBe(1);
    expect(await f.once()).toBe(0);
    expect((await f.only()).content).toBe("one");
  });

  it("keeps the last good Card when a page breaks, and still syncs the others", async () => {
    const f = await openFolder();
    f.save("a.html", `<img src="a.png">`);
    f.save("a.png", "A");
    f.save("b.html", "one");
    await f.once();
    const before = await f.cards();
    rmSync(join(f.root, "a.png"));
    f.save("b.html", "two");
    expect(await f.once()).toBe(1);
    const after = await f.cards();
    expect(after[0]).toEqual(before[0]);
    expect(after[1]?.content).toBe("two");
    expect(f.err).toEqual([expect.stringMatching(/^a\.html: not synced\. ENOENT/)]);

    rmSync(join(f.root, "a.html"));
    expect(await f.once()).toBe(0);
    expect(await f.cards()).toEqual(after);
    expect(f.out.at(-2)).toBe(`a.html: file is gone. Kept Card ${before[0]?.id}.`);
  });

  it("never follows links or publishes hidden, oversized or special files", async () => {
    const f = await openFolder();
    writeFileSync(join(f.home, "secret.png"), "SECRET");
    mkdirSync(join(f.home, "outside"));
    writeFileSync(join(f.home, "outside/secret.html"), "SECRET");
    writeFileSync(join(f.home, "outside/secret.png"), "SECRET");
    symlinkSync(join(f.home, "secret.png"), join(f.root, "link.png"));
    symlinkSync(join(f.home, "outside/secret.html"), join(f.root, "link.html"));
    symlinkSync(join(f.home, "outside"), join(f.root, "linked"));
    f.save(".hidden/a.html", "SECRET");
    f.save(".a.html", "SECRET");
    f.save("node_modules/pkg/a.html", "SECRET");
    execFileSync("mkfifo", [join(f.root, "pipe.png")]);
    f.save("big.png", "");
    truncateSync(join(f.root, "big.png"), MAX_BODY_BYTES + 1);
    f.save("full.png", "");
    truncateSync(join(f.root, "full.png"), MAX_BODY_BYTES);
    expect(readDesignFile(f.root, "full.png")).toHaveLength(MAX_BODY_BYTES);
    f.save("long.mp4", "");
    truncateSync(join(f.root, "long.mp4"), MAX_BODY_BYTES + 1);
    f.save("a.html", `<img src="link.png">`);
    f.save("b.html", `<img src="linked/secret.png">`);
    f.save("c.html", `<img src="pipe.png">`);
    f.save("d.html", `<img src="big.png">`);
    f.save("e.html", `<img src="../secret.png">`);
    f.save("ok.html", `<video src="long.mp4"></video>`);
    expect(await f.once()).toBe(1);
    expect(f.err).toEqual([
      "a.html: not synced. link.png is a link or not a regular file",
      "b.html: not synced. linked/secret.png is a link or not a regular file",
      "c.html: not synced. pipe.png is a link or not a regular file",
      `d.html: not synced. big.png is over ${MAX_BODY_BYTES} bytes`,
      `e.html: not synced. "../secret.png" in e.html is hidden or outside the folder`,
    ]);
    expect((await f.only()).id).toMatch(/^design-ok-/);
    expect(f.requests.filter((line) => line === "POST /v1/assets")).toHaveLength(1);
  });

  it("prints the notes that its write took from the caller's feedback", async () => {
    const f = await openFolder();
    f.save("a.html", "one");
    await f.draugh.workspace.main.createMark(
      {
        text: "tighten\n this",
        target: { cardId: null, x: 0, y: 0, w: 10, h: 10 },
        anchor: { x: 0, y: 0 },
        strokes: [],
        shapes: [],
      },
      { ...humanCaller, instance: iid("ana@mac") },
    );
    expect(await f.once()).toBe(0);
    expect(f.out[0]).toBe("m1  open  -  tighten this");
  });

  it("refuses a missing folder, a file, no argument and too many pages before writing", async () => {
    const f = await openFolder();
    for (let page = 0; page < 50; page += 1) f.save(`${page}.html`, "x");
    expect(await f.once()).toBe(0);
    f.save("51.html", "x");
    f.requests.length = 0;
    expect(await f.once()).toBe(1);
    expect(await f.run(["designs"])).toBe(1);
    expect(await f.run(["gone", "--once"])).toBe(1);
    expect(await f.run(["designs/1.html", "--once"])).toBe(1);
    expect(await f.run([])).toBe(1);
    const tooMany = `${f.root} holds 51 HTML files. Choose a folder with at most 50`;
    expect(f.err).toEqual([
      tooMany,
      tooMany,
      expect.stringContaining("ENOENT"),
      expect.stringContaining("ENOTDIR"),
      expect.stringContaining("Usage: draugh design-sync <folder>"),
    ]);
    expect(f.requests).toEqual([]);
  });

  it("keeps separate records for each Board, and works on a Board opened directly", async () => {
    const f = await openFolder();
    f.save("a.html", "one");
    await f.once();
    const direct = { DESK_DATABASE_URL: process.env["DRAUGH_TEST_DATABASE_URL"]!, DESK_BOARD_DIR: join(f.home, "own") };
    expect(await f.once({ env: direct })).toBe(0);
    f.save("a.html", "two");
    expect(await f.once({ env: direct })).toBe(0);
    const lines: Array<string> = [];
    const { id } = await f.only();
    await startCli(["read", id], { env: direct, home: f.home, log: (line) => lines.push(line) });
    expect(lines[1]).toBe("two");
    expect((await f.only()).content).toBe("one");
    expect(readdirSync(join(f.home, ".local/state/draugh/design-sync"))).toHaveLength(2);
  });
});

it("describes a failure that isn't an Error", () => {
  expect(describeError("boom")).toBe("boom");
});

describe("design-sync watching", () => {
  it("follows edits, atomic saves, new pages and deletions until it is stopped", async () => {
    const f = await openFolder();
    f.save("a.html", `<link rel="stylesheet" href="a.css">`);
    f.save("a.css", "one");
    const end = f.watch();
    await eventually(async () => expect((await f.only()).content).toBe("<style>one</style>"));
    f.save("a.css", "two");
    await eventually(async () => expect((await f.only()).content).toBe("<style>two</style>"));
    writeFileSync(join(f.home, "a.css.tmp"), "six");
    renameSync(join(f.home, "a.css.tmp"), join(f.root, "a.css"));
    await eventually(async () => expect((await f.only()).content).toBe("<style>six</style>"));
    f.save("b.html", "b");
    await eventually(async () => expect(await f.cards()).toHaveLength(2));
    rmSync(join(f.root, "b.html"));
    await eventually(() => expect(f.out.at(-1)).toMatch(/^b\.html: file is gone\. Kept Card design-b-/));
    expect(await end()).toBe(0);
    expect(await f.cards()).toHaveLength(2);
    expect(f.out).toHaveLength(3);
    expect(f.err).toEqual([]);
  });

  it("waits for a burst of saves to settle, then sends the last one", async () => {
    const f = await openFolder();
    f.save("a.html", "0");
    f.watch();
    await eventually(async () => expect((await f.only()).content).toBe("0"));
    for (let save = 1; save <= 200; save += 1) f.save("a.html", String(save));
    await eventually(async () => expect((await f.only()).content).toBe("200"));
    expect((await f.only()).rev).toBe(2);
  });

  it("waits between retries", async () => {
    const f = await openFolder();
    f.save("a.html", "one");
    await f.once();
    await f.edit("theirs");
    f.save("a.html", "two");
    const reads: Array<number> = [];
    const fetchImpl: typeof fetch = (input, init) => {
      reads.push(performance.now());
      return fetch(input, init);
    };
    const stop = new AbortController();
    const done = f.run(["designs"], { signal: stop.signal, designPollMs: 25, fetchImpl });
    await eventually(() => expect(reads).toHaveLength(2));
    stop.abort();
    await done;
    expect(reads[1]! - reads[0]!).toBeGreaterThan(400);
  });

  it("retries by itself, reports each problem once, and survives losing the folder", async () => {
    const f = await openFolder();
    f.save("a.html", "one");
    f.watch();
    await eventually(async () => expect((await f.only()).content).toBe("one"));
    await f.edit("theirs");
    f.save("a.html", "two");
    await eventually(() => expect(f.err).toHaveLength(1));
    const reads = f.requests.length;
    await eventually(() => expect(f.requests.length).toBeGreaterThan(reads + 1));
    expect(f.err).toHaveLength(1);
    await f.edit("one");
    await eventually(async () => expect((await f.only()).content).toBe("two"));
    const settled = f.requests.length;

    renameSync(f.root, `${f.root}-away`);
    await eventually(() => expect(f.err.at(-1)).toContain(`${f.root}: ENOENT`));
    expect(existsSync(f.root)).toBe(false);
    expect((await f.only()).content).toBe("two");
    renameSync(`${f.root}-away`, f.root);
    f.save("a.html", "three");
    await eventually(async () => expect((await f.only()).content).toBe("three"));
    expect(f.err).toHaveLength(2);
    expect(f.requests.slice(settled).filter((line) => line.startsWith("PUT"))).toHaveLength(1);
  });
});
