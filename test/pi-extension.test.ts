import { mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import draughExtension, {
  assetContentType,
  draughConfig,
  feedbackSummary,
  localPath,
  type PiCommand,
  type PiContext,
  type PiTool,
  type PiToolResult,
} from "../extensions/draugh.js";
import { AssetStoreLayer } from "../src/adapters/fs/assets.ts";
import { createDeskHttpServer } from "../src/adapters/http/server.ts";
import { makeAuthHandlers } from "../src/control/handlers.ts";
import {
  humanCaller,
  iid,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeWorkspaceStore,
  runWorkspace,
} from "./fakes.ts";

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

const tempDir = (): string => mkdtempSync(join(tmpdir(), "draugh-pi-"));

const startDraugh = async () => {
  const assetsDir = tempDir();
  const layer = Layer.mergeAll(
    makeFakeBoardStore({ cards: [], marks: [] }).layer,
    makeFakeCapture().layer,
    makeFakeEventBus().layer,
    makeFakeAuthStore(new Map([["127.0.0.1", iid("tri@mac")]])).layer,
    makeFakeWorkspaceStore().layer,
  );
  const { workspace } = runWorkspace(layer, () => 0, { layer: AssetStoreLayer(assetsDir) });
  const auth = Effect.runSync(Effect.provide(makeAuthHandlers, layer));
  const desk = createDeskHttpServer({
    workspace,
    auth,
    tailnetOnly: true,
    sandboxOrigin: "http://127.0.0.1:4243",
  });
  listening.push(desk.server);
  await new Promise<void>((done) => desk.server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(desk.server.address() as AddressInfo).port}`;
  return { url, assetsDir, auth };
};

interface SeenRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly body: Buffer;
}

const startEcho = async (reply: { readonly status: number; readonly body: string } = { status: 200, body: "{}" }) => {
  const seen: Array<SeenRequest> = [];
  const server = createServer((req, res) => {
    const chunks: Array<Buffer> = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(reply.status, { "content-type": "text/plain" });
      res.end(reply.body);
    });
  });
  listening.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { ctx } = makeContext(tempDir());
  const sent = async (env: Record<string, string>, name: string, params: Record<string, unknown> = {}) => {
    seen.length = 0;
    await loadExtension({ DRAUGH_URL: url, ...env }).run(`draugh_${name}`, params, ctx);
    const [request] = seen;
    if (request === undefined || seen.length !== 1) throw new Error(`expected one request, saw ${seen.length}`);
    return { ...request, json: (): unknown => JSON.parse(request.body.toString("utf8")) };
  };
  return { url, ctx, sent };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const requestLine = (request: SeenRequest): string =>
  `${request.method} ${request.url}${request.body.byteLength === 0 ? "" : ` ${request.body.toString("utf8")}`}`;

const postJson = (url: string, json: unknown): Promise<Response> =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });

const enrollAgent = async (auth: Awaited<ReturnType<typeof startDraugh>>["auth"]) => {
  const scopes = ["read", "write", "edit"] as const;
  const ticket = await auth.enroll({ name: "pi", label: "test", host: "test", requestedScopes: scopes });
  await auth.approve({ userCode: ticket.userCode, scopes }, humanCaller);
  const claimed = await auth.pollEnrollment(ticket.enrollmentId);
  if (claimed.status !== "approved") throw new Error("missing test grant");
  return claimed.token;
};

const leaveMark = async (url: string, cardId: string, text: string): Promise<string> => {
  const res = await postJson(`${url}/v1/marks`, {
    text,
    target: { cardId, x: 0, y: 0, w: 100, h: 40 },
    anchor: { x: 10, y: 10 },
    strokes: [],
    shapes: [],
  });
  return ((await res.json()) as { id: string }).id;
};

const makeContext = (cwd: string, branch: ReadonlyArray<unknown> = []) => {
  const statuses: Array<string> = [];
  const notices: Array<string> = [];
  const ctx: PiContext = {
    cwd,
    ui: {
      setStatus: (key, value) => statuses.push(`${key}=${value}`),
      notify: (message, level) => notices.push(`${level}: ${message}`),
    },
    sessionManager: { getBranch: () => branch },
  };
  return { ctx, statuses, notices };
};

const loadExtension = (env: Record<string, string | undefined>) => {
  const tools = new Map<string, PiTool>();
  const commands = new Map<string, PiCommand>();
  const handlers = new Map<string, (event: unknown, ctx: PiContext) => void>();
  draughExtension(
    {
      on: (event, handler) => handlers.set(event, handler),
      registerCommand: (name, command) => commands.set(name, command),
      registerTool: (tool) => tools.set(tool.name, tool),
    },
    env,
  );
  const tool = (name: string): PiTool => {
    const found = tools.get(name);
    if (found === undefined) throw new Error(`tool ${name} is not registered`);
    return found;
  };
  return {
    tools,
    getTool: tool,
    commands,
    startSession: (ctx: PiContext) => handlers.get("session_start")?.({}, ctx),
    run: (name: string, params: Record<string, unknown>, ctx: PiContext): Promise<PiToolResult> =>
      tool(name).execute("call-1", params, undefined, undefined, ctx),
  };
};

const textOf = (result: PiToolResult): string =>
  result.content.map((block) => (block.type === "text" ? block.text : "")).join("");

interface CardView {
  readonly id: string;
  readonly kind: string;
  readonly rev: number;
  readonly baseVersion: string;
  readonly title: string;
  readonly frame: { readonly x: number; readonly y: number };
}

const jsonOf = <T>(result: PiToolResult): T => JSON.parse(textOf(result).split("\n\nNew human marks")[0] ?? "") as T;

const connect = async (extraEnv: Record<string, string> = {}) => {
  const draugh = await startDraugh();
  const token = await enrollAgent(draugh.auth);
  const pi = loadExtension({ DRAUGH_URL: `${draugh.url}/`, DRAUGH_TOKEN: token, ...extraEnv });
  const cwd = tempDir();
  const session = makeContext(cwd);
  pi.startSession(session.ctx);
  const run = (name: string, params: Record<string, unknown> = {}) => pi.run(`draugh_${name}`, params, session.ctx);
  return { ...draugh, ...session, pi, cwd, run, host: draugh.url.replace("http://", "") };
};

describe("extensions/draugh helpers", () => {
  it("reads DRAUGH_URL, DRAUGH_TOKEN, and DRAUGH_BOARD, treating blank as unset", () => {
    expect(draughConfig({})).toEqual({
      baseUrl: "http://127.0.0.1:4242",
      token: "",
      exeDevToken: "",
      board: "main",
    });
    expect(draughConfig({ DRAUGH_URL: "  ", DRAUGH_TOKEN: " ", DRAUGH_BOARD: "" })).toEqual(draughConfig({}));
    expect(
      draughConfig({
        DRAUGH_URL: " https://desk.ts.net// ",
        DRAUGH_TOKEN: " tok ",
        DRAUGH_EXE_DEV_TOKEN: " exe ",
        DRAUGH_BOARD: " side ",
      }),
    ).toEqual({ baseUrl: "https://desk.ts.net", token: "tok", exeDevToken: "exe", board: "side" });
  });

  it("resolves @path and plain paths against the working directory", () => {
    expect(localPath("/work", "@shots/a.png")).toBe(resolve("/work", "shots/a.png"));
    expect(localPath("/work", "notes@v2.md")).toBe(resolve("/work", "notes@v2.md"));
    expect(localPath("/work", "/abs/plan.md")).toBe("/abs/plan.md");
  });

  it("infers upload content types and rejects files Draugh cannot serve", () => {
    expect(
      ["a.png", "a.JPG", "a.jpeg", "a.gif", "a.webp", "a.avif", "a.mp4", "a.webm", "a.mov"].map(assetContentType),
    ).toEqual([
      "image/png",
      "image/jpeg",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "image/avif",
      "video/mp4",
      "video/webm",
      "video/quicktime",
    ]);
    expect(() => assetContentType("notes.svg")).toThrow(
      "Draugh assets must be PNG, JPEG, GIF, WebP, AVIF, MP4, WebM, or MOV files; got notes.svg",
    );
  });

  it("summarizes piggybacked marks one per line and stays silent without any", () => {
    expect(feedbackSummary(undefined)).toBe("");
    expect(feedbackSummary([])).toBe("");
    expect(feedbackSummary("m1")).toBe("");
    expect(
      feedbackSummary([
        { id: "m1", text: "tighten\n  this", target: { cardId: "plan" } },
        { id: "m2", text: "  ", target: {} },
        { id: "m3" },
      ]),
    ).toBe(
      "\n\nNew human marks delivered with this result:\n- m1 on card plan: tighten this\n- m2 on the canvas: (ink only; see the crop)\n- m3 on the canvas: (ink only; see the crop)",
    );
  });
});

describe("extensions/draugh registration", () => {
  it("registers native draugh_* tools with prompt snippets, guidelines, and board scoping", () => {
    const { tools, getTool } = loadExtension({});
    expect([...tools.keys()]).toEqual([
      "draugh_get_design_guide",
      "draugh_board_snapshot",
      "draugh_read_card",
      "draugh_write_card",
      "draugh_read_markdown_blocks",
      "draugh_edit_markdown_block",
      "draugh_place_card",
      "draugh_fork_card",
      "draugh_create_instances",
      "draugh_connect_cards",
      "draugh_mutate_canvas",
      "draugh_read_annotations",
      "draugh_list_marks",
      "draugh_get_mark_crop",
      "draugh_ack_mark",
      "draugh_reserve_card",
      "draugh_focus_viewport",
      "draugh_upload_asset",
      "draugh_list_projects",
      "draugh_create_board",
      "draugh_rename_board",
      "draugh_settle_board",
    ]);
    const workspaceTools = ["get_design_guide", "upload_asset", "list_projects", "create_board"];
    for (const [name, tool] of tools) {
      expect(tool.label).toMatch(/^Draugh /);
      expect(tool.parameters.type).toBe("object");
      for (const guideline of tool.promptGuidelines ?? []) expect(guideline).toContain("draugh_");
      const scoped = !workspaceTools.includes(name.replace("draugh_", ""));
      expect("boardId" in tool.parameters.properties, name).toBe(scoped);
    }
    expect(getTool("draugh_write_card").parameters.required).toEqual(["id", "kind"]);
    expect(getTool("draugh_board_snapshot").parameters.required).toEqual([]);
    expect(getTool("draugh_write_card").promptGuidelines?.join(" ")).toContain("userFeedback[]");
    expect(getTool("draugh_get_design_guide").promptGuidelines?.[0]).toContain("before the first");
  });

  it("keeps every tool's prompt text and parameter schema stable", async () => {
    const { tools, commands } = loadExtension({});
    const definitions = [...tools.values()].map(({ execute: _execute, ...definition }) => definition);
    const surface = { command: commands.get("draugh")?.description, tools: definitions };
    await expect(`${JSON.stringify(surface, null, 2)}\n`).toMatchFileSnapshot(
      "./__snapshots__/pi-extension-tools.snap",
    );
  });

  it("shows the active board in the status bar and switches it with /draugh", async () => {
    const { commands, startSession } = loadExtension({ DRAUGH_URL: "https://desk.ts.net/", DRAUGH_BOARD: "side" });
    const { ctx, statuses, notices } = makeContext("/work");
    startSession(ctx);
    expect(statuses).toEqual(["draugh=draugh side @ desk.ts.net"]);

    const command = commands.get("draugh");
    expect(command?.description).toContain("/draugh [board <id> | reset]");
    await command?.handler("", ctx);
    await command?.handler("  board   retro ", ctx);
    await command?.handler("board", ctx);
    await command?.handler("reset", ctx);
    expect(notices).toEqual([
      "info: draugh: https://desk.ts.net (board side)",
      "info: draugh: https://desk.ts.net (board retro)",
      "info: draugh: https://desk.ts.net (board retro)",
      "info: draugh: https://desk.ts.net (board side)",
    ]);
    expect(statuses.slice(1)).toEqual(["draugh=draugh retro @ desk.ts.net", "draugh=draugh side @ desk.ts.net"]);
  });

  it("restores the active board from the last draugh tool result when a session resumes", () => {
    const toolResult = (toolName: string, details: unknown) => ({
      type: "message",
      message: { role: "toolResult", toolName, details },
    });
    const branch = [
      null,
      { type: "custom" },
      { type: "message", message: { role: "user", details: { activeBoard: "typed" } } },
      toolResult("draugh_create_board", { activeBoard: "retro" }),
      toolResult("sideshow_publish", { activeBoard: "other-tool" }),
      toolResult("draugh_get_design_guide", { activeBoard: 7 }),
      toolResult("draugh_board_snapshot", undefined),
      { type: "message", message: { role: "toolResult", details: { activeBoard: "unnamed" } } },
    ];
    const resumed = makeContext("/work", branch);
    loadExtension({}).startSession(resumed.ctx);
    expect(resumed.statuses).toEqual(["draugh=draugh retro @ 127.0.0.1:4242"]);

    const fresh = makeContext("/work");
    loadExtension({}).startSession(fresh.ctx);
    expect(fresh.statuses).toEqual(["draugh=draugh main @ 127.0.0.1:4242"]);
  });
});

describe("extensions/draugh HTTP wiring", () => {
  it("resumes on a new board even when a call made beside its creation finishes first", async () => {
    let finishRead = (): void => {};
    const readFinished = new Promise<void>((done) => {
      finishRead = done;
    });
    const server = createServer(async (req, res) => {
      if (req.url === "/v1/boards") await readFinished;
      res.end(JSON.stringify({ id: "retro" }));
    });
    listening.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const env = { DRAUGH_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    const pi = loadExtension(env);
    const session = makeContext("/work");
    pi.startSession(session.ctx);

    const creating = pi.run("draugh_create_board", { name: "Retro" }, session.ctx);
    if (pi.tools.get("draugh_create_board")?.executionMode === "sequential") {
      finishRead();
      await creating;
    }
    const snapshot = await pi.run("draugh_board_snapshot", {}, session.ctx);
    finishRead();
    const saved = [
      { toolName: "draugh_create_board", details: (await creating).details },
      { toolName: "draugh_board_snapshot", details: snapshot.details },
    ];

    const resumed = makeContext(
      "/work",
      saved.map((result) => ({ type: "message", message: { role: "toolResult", ...result } })),
    );
    loadExtension(env).startSession(resumed.ctx);
    expect(session.statuses.at(-1)).toContain("draugh retro @");
    expect(resumed.statuses).toEqual([session.statuses.at(-1)]);
  });

  it("fetches the design guide as text", async () => {
    const { run } = await connect();
    const guide = await run("get_design_guide");
    expect(textOf(guide)).toContain("# draugh — design guide for agents");
    expect(guide.details).toEqual({ activeBoard: "main" });
  });

  it("creates a card from content, revises it from an @path file, and reports conflicts with the fix", async () => {
    const { run, cwd } = await connect();
    const created = jsonOf<CardView>(
      await run("write_card", { id: "plan", kind: "md", content: "# Plan v1", title: "Plan", frame: { x: 40, y: 80 } }),
    );
    expect(created).toMatchObject({ id: "plan", kind: "md", rev: 1, title: "Plan", frame: { x: 40, y: 80 } });

    writeFileSync(join(cwd, "plan.md"), "# Plan v2 from disk\n");
    const revised = await run("write_card", {
      id: "plan",
      kind: "md",
      path: "@plan.md",
      baseVersion: created.baseVersion,
      idempotencyKey: "plan-v2",
    });
    expect(jsonOf<CardView>(revised)).toMatchObject({ id: "plan", rev: 2 });
    expect(revised.details).toMatchObject({ activeBoard: "main", result: { id: "plan", rev: 2 } });
    const retried = await run("write_card", {
      id: "plan",
      kind: "md",
      path: "plan.md",
      baseVersion: created.baseVersion,
      idempotencyKey: "plan-v2",
    });
    expect(jsonOf<CardView>(retried)).toMatchObject({ rev: 2 });

    const read = jsonOf<{ content: string; baseVersion: string }>(await run("read_card", { id: "plan" }));
    expect(read.content).toBe("# Plan v2 from disk\n");

    await expect(run("write_card", { id: "plan", kind: "md", content: "# stale" })).rejects.toThrow(
      new RegExp(
        `^Draugh PUT /v1/cards/plan failed: conflict: .* Current baseVersion: ${read.baseVersion}\\. Call draugh_read_card before you retry\\.$`,
      ),
    );
    await expect(run("write_card", { id: "plan", kind: "md" })).rejects.toThrow("Provide content or path.");
  });

  it("copies a card into Markdown on the active board and reads back a page over HTTP", async () => {
    const { run } = await connect();
    await run("create_board", { name: "Retro" });
    await run("write_card", { id: "demo", kind: "html", title: "Proof", content: "<p>Result</p>" });
    const id = "plan";
    await run("write_card", { id, kind: "md", content: "# Plan" });
    const { baseVersion } = jsonOf<CardView>(await run("read_markdown_blocks", { id }));
    const edited = await run("edit_markdown_block", {
      id,
      baseVersion,
      edit: { op: "insert_card", index: 1, cardId: "demo" },
    });
    expect(jsonOf<CardView>(edited)).toMatchObject({ id, rev: 2 });
    expect((await run("read_markdown_blocks", { id, start: 1 })).details).toMatchObject({
      activeBoard: "retro",
      result: {
        totalBlocks: 4,
        blocks: [
          { index: 1, text: "## Proof" },
          { index: 2, text: "[Open live card](/s/demo?board=retro)" },
          { index: 3, text: "> Result" },
        ],
      },
    });
    await expect(run("read_markdown_blocks", { id, start: -1 })).rejects.toThrow("blockStart");
  });

  it("confines Card uploads to bounded regular files in the workspace", async () => {
    const { run, cwd } = await connect();
    const outside = join(tempDir(), "outside.html");
    writeFileSync(outside, "<p>private</p>");
    symlinkSync(outside, join(cwd, "link.html"));
    writeFileSync(join(cwd, "large.html"), "");
    truncateSync(join(cwd, "large.html"), 2 * 1024 * 1024 + 1);
    const put = (path: string) => run("write_card", { id: "plan", kind: "html", path });
    await expect(put(outside)).rejects.toThrow("Card path must stay inside");
    await expect(put("link.html")).rejects.toThrow("via symlink");
    await expect(put("large.html")).rejects.toThrow("Card file exceeds");
  });

  it("honors Pi cancellation before reading a file or posting a write", async () => {
    const { tools } = loadExtension({});
    const write = tools.get("draugh_write_card");
    const { ctx } = makeContext(tempDir());
    const stop = new Error("Cancelled by Pi");
    await expect(write?.execute("id", { path: "missing.md" }, AbortSignal.abort(stop), undefined, ctx)).rejects.toBe(
      stop,
    );
  });

  it("propagates cancellation during an HTTP request without reporting an unreachable server", async () => {
    const controller = new AbortController();
    const stop = new Error("Stop this request");
    const server = createServer(() => controller.abort(stop));
    listening.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const read = loadExtension({ DRAUGH_URL: url }).tools.get("draugh_board_snapshot");
    const { ctx } = makeContext(tempDir());
    await expect(read?.execute("id", {}, controller.signal, undefined, ctx)).rejects.toBe(stop);
  });

  it("reads past the 8,000 character cap only with raw", async () => {
    const { run } = await connect();
    await run("write_card", { id: "long", kind: "md", content: "x".repeat(9000) });
    expect(jsonOf<{ truncated: boolean }>(await run("read_card", { id: "long" })).truncated).toBe(true);
    const raw = jsonOf<{ truncated: boolean; content: string }>(await run("read_card", { id: "long", raw: true }));
    expect(raw).toMatchObject({ truncated: false });
    expect(raw.content).toHaveLength(9000);
  });

  it("surfaces validation issues and unknown ids from the error envelope", async () => {
    const { run } = await connect();
    await expect(run("write_card", { id: "bad", kind: "poem", content: "x" })).rejects.toThrow(
      /^Draugh PUT \/v1\/cards\/bad failed: bad_request: card write failed validation \[kind: .+\]$/,
    );
    await expect(run("read_card", { id: "missing" })).rejects.toThrow(
      "Draugh GET /v1/cards/missing failed: not_found: card missing not found",
    );
    await expect(run("read_markdown_blocks", { id: "missing" })).rejects.toThrow("not_found: card missing not found");
    await expect(run("get_mark_crop", { id: "m 9/x" })).rejects.toThrow(
      "Draugh GET /v1/marks/m%209%2Fx/crop.png failed: bad_request: invalid mark id [id: expected m<number>]",
    );
  });

  it("places, forks, connects, and disconnects cards", async () => {
    const { run } = await connect();
    await run("write_card", { id: "a", kind: "md", content: "# A" });
    const placed = jsonOf<CardView>(await run("place_card", { id: "a", x: 300, y: 120 }));
    expect(placed.frame).toMatchObject({ x: 300, y: 120 });

    const forkB = { sourceId: "a", id: "b", title: "B", idempotencyKey: "f1" };
    expect(jsonOf<CardView>(await run("fork_card", forkB))).toMatchObject({ id: "b", title: "B", rev: 1 });
    expect(jsonOf<CardView>(await run("fork_card", forkB))).toMatchObject({ id: "b", rev: 1 });
    const derived = jsonOf<CardView>(await run("fork_card", { sourceId: "a" }));
    expect(derived.id).not.toBe(jsonOf<CardView>(await run("fork_card", { sourceId: "a" })).id);

    await run("write_card", { id: "c", kind: "md", content: "# C" });
    const edgesOf = (result: PiToolResult) =>
      jsonOf<{ edges: ReadonlyArray<{ from: string; to: string }> }>(result).edges.map((e) => `${e.from}>${e.to}`);
    expect(edgesOf(await run("connect_cards", { from: "b", to: "c", action: "connect" }))).toContain("b>c");
    await expect(run("connect_cards", { from: "a", to: "c" })).rejects.toThrow(
      "Draugh POST /v1/edges failed: bad_request: lineage edges must form a tree: card c already has parent b [to: card c already has parent b; disconnect b -> c first]",
    );
    expect(edgesOf(await run("connect_cards", { from: "b", to: "c", action: "disconnect" }))).not.toContain("b>c");
    expect(edgesOf(await run("connect_cards", { from: "a", to: "c", style: "sketchy" }))).toContain("a>c");
  });

  it("draws on the canvas, reads annotations, and pans the viewport", async () => {
    const { run, url } = await connect();
    await run("write_card", { id: "a", kind: "md", content: "# A" });
    const canvas = jsonOf<{ ink: ReadonlyArray<{ id: string; kind: string }> }>(
      await run("mutate_canvas", { upsertShapes: [{ id: "sh-box", kind: "rect", x1: 0, y1: 0, x2: 120, y2: 60 }] }),
    );
    expect(canvas.ink).toEqual([expect.objectContaining({ id: "sh-box", kind: "rect" })]);

    const all = jsonOf<{ shapes: ReadonlyArray<{ id: string }> }>(await run("read_annotations"));
    expect(all.shapes.map((shape) => shape.id)).toEqual(["sh-box"]);
    const area = { x: 120, y: 60, w: 10, h: 10 };
    const scopedShapes = (args: Record<string, unknown>) =>
      run("read_annotations", args).then((r) => jsonOf<{ shapes: unknown[] }>(r).shapes);
    expect(await scopedShapes({ ids: ["sh-box"], bounds: area, limit: 1 })).toHaveLength(1);
    expect(await scopedShapes({ ids: [] })).toEqual([]);
    expect(await scopedShapes({ bounds: { ...area, x: 121 } })).toEqual([]);
    await expect(scopedShapes({ limit: -1 })).rejects.toThrow("bad_request");
    expect(await leaveMark(url, "a", "see the box")).toBe("m1");
    const scoped = jsonOf<{ marks: ReadonlyArray<{ id: string }> }>(
      await run("read_annotations", { cardId: "a", includeResolved: true }),
    );
    expect(scoped.marks.map((mark) => mark.id)).toEqual(["m1"]);

    await run("focus_viewport", { cardId: "a" });
    await expect(run("focus_viewport", { cardId: "nope" })).rejects.toThrow("not_found");
  });

  it("runs the red-pen loop: piggybacked feedback, mark list, crop image, and ack", async () => {
    const { run, url } = await connect();
    const created = jsonOf<CardView>(await run("write_card", { id: "plan", kind: "md", content: "# Plan" }));
    const markId = await leaveMark(url, "plan", "cap retries\nat 3");

    const revised = await run("write_card", {
      id: "plan",
      kind: "md",
      content: "# Plan, capped",
      baseVersion: created.baseVersion,
    });
    expect(textOf(revised)).toContain(
      `\n\nNew human marks delivered with this result:\n- ${markId} on card plan: cap retries at 3`,
    );
    const again = await run("place_card", { id: "plan", x: 10 });
    expect(textOf(again)).not.toContain("New human marks");

    const open = jsonOf<{ items: ReadonlyArray<{ id: string; status: string }> }>(await run("list_marks"));
    expect(open.items).toEqual([expect.objectContaining({ id: markId, status: "open" })]);
    const none = jsonOf<{ items: ReadonlyArray<unknown> }>(
      await run("list_marks", { status: "resolved", cardId: "plan", limit: 5 }),
    );
    expect(none.items).toEqual([]);

    const crop = await run("get_mark_crop", { id: markId });
    expect(crop.content[0]).toEqual({ type: "text", text: expect.stringMatching(/^Crop of mark m1 \(\d+ bytes\)\.$/) });
    const image = crop.content[1];
    expect(image).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(image?.type === "image" && Buffer.from(image.data, "base64").byteLength).toBeGreaterThan(0);
    expect(crop.details).toEqual({ activeBoard: "main" });

    const acked = jsonOf<{ mark: { seenBy: Record<string, string>; replyCount: number } }>(
      await run("ack_mark", { id: markId, status: "addressed", body: "capped at 3" }),
    );
    expect(acked.mark).toMatchObject({ seenBy: { "pi@test": "addressed" }, replyCount: 1 });
  });

  it("uploads a local @path asset straight from disk and explains how to embed it", async () => {
    const { run, cwd, assetsDir } = await connect();
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    writeFileSync(join(cwd, "shot.png"), bytes);
    const uploaded = await run("upload_asset", { path: "@shot.png" });
    const [name = ""] = readdirSync(assetsDir);
    expect(new Uint8Array(readFileSync(join(assetsDir, name)))).toEqual(bytes);
    expect(textOf(uploaded)).toBe(
      `Uploaded image/png asset (7 bytes)\nurl: /a/${name}\nEmbed it as ![alt](/a/${name}) in an md card, <img src="/a/${name}"> or <video src="/a/${name}" controls playsinline> in an html card, or as an image card with content {"url":"/a/${name}","alt":"..."}.`,
    );
    expect(textOf(uploaded)).not.toContain(Buffer.from(bytes).toString("base64"));

    writeFileSync(join(cwd, "clip.bin"), bytes);
    await run("upload_asset", { path: "clip.bin", contentType: "video/mp4" });
    expect(readdirSync(assetsDir).filter((file) => file.endsWith(".mp4"))).toHaveLength(1);
    await expect(run("upload_asset", { path: "clip.bin" })).rejects.toThrow("Draugh assets must be");

    const outside = tempDir();
    const secret = join(outside, "secret.png");
    writeFileSync(secret, bytes);
    symlinkSync(secret, join(cwd, "escape.png"));
    mkdirSync(join(cwd, "folder.png"));
    writeFileSync(join(cwd, "empty.png"), "");
    writeFileSync(join(cwd, "huge.png"), "");
    truncateSync(join(cwd, "huge.png"), 16 * 1024 * 1024 + 1);
    await expect(run("upload_asset", { path: "../secret.png" })).rejects.toThrow(
      "Asset path must stay inside the working directory",
    );
    await expect(run("upload_asset", { path: ".", contentType: "image/png" })).rejects.toThrow(
      "Asset path must stay inside the working directory",
    );
    await expect(run("upload_asset", { path: "..", contentType: "image/png" })).rejects.toThrow(
      "Asset path must stay inside the working directory",
    );
    await expect(run("upload_asset", { path: secret })).rejects.toThrow(
      "Asset path must stay inside the working directory",
    );
    await expect(run("upload_asset", { path: "escape.png" })).rejects.toThrow(
      "Asset path escapes the working directory via symlink",
    );
    await expect(run("upload_asset", { path: "folder.png" })).rejects.toThrow("Asset path must be a regular file");
    await expect(run("upload_asset", { path: "empty.png" })).rejects.toThrow("Asset file is empty");
    await expect(run("upload_asset", { path: "huge.png" })).rejects.toThrow("Asset file exceeds");
    writeFileSync(join(cwd, "huge.mp4"), "");
    truncateSync(join(cwd, "huge.mp4"), 64 * 1024 * 1024 + 1);
    await expect(run("upload_asset", { path: "huge.mp4" })).rejects.toThrow("Asset file exceeds");

    const { sent, ctx } = await startEcho();
    writeFileSync(join(ctx.cwd, "exact.png"), "");
    truncateSync(join(ctx.cwd, "exact.png"), 16 * 1024 * 1024);
    expect((await sent({}, "upload_asset", { path: "exact.png" })).body.byteLength).toBe(16 * 1024 * 1024);
    writeFileSync(join(ctx.cwd, "big.mp4"), "");
    truncateSync(join(ctx.cwd, "big.mp4"), 16 * 1024 * 1024 + 1);
    expect((await sent({}, "upload_asset", { path: "big.mp4" })).body.byteLength).toBe(16 * 1024 * 1024 + 1);
  });

  it("reserves with an agent token, and without one only lists what others reserved", async () => {
    const { url, auth } = await startDraugh();
    const { ctx } = makeContext(tempDir());
    const agent = loadExtension({ DRAUGH_URL: url, DRAUGH_TOKEN: await enrollAgent(auth) });
    const person = loadExtension({ DRAUGH_URL: url });
    const reserve = { action: "claim", target: { kind: "card", id: "plan" } };
    await agent.run("draugh_write_card", { id: "plan", kind: "md", content: "x" }, ctx);
    expect(jsonOf(await agent.run("draugh_reserve_card", reserve, ctx))).toMatchObject({ held: true });
    const list = async () => jsonOf(await person.run("draugh_reserve_card", { action: "list" }, ctx));
    expect(await list()).toMatchObject({ reservations: [{ instance: "pi@test" }] });
    await expect(person.run("draugh_reserve_card", reserve, ctx)).rejects.toThrow("An agent needs its own token");
    await expect(person.run("draugh_reserve_card", { ...reserve, action: "release" }, ctx)).rejects.toThrow(
      "It may have a new holder.",
    );
    expect(await list()).toMatchObject({ reservations: [{ instance: "pi@test" }] });
  });

  it("creates a board, makes it active, and scopes later calls to it unless boardId says otherwise", async () => {
    const { run, statuses, host } = await connect({ DRAUGH_BOARD: "main" });
    const board = jsonOf<{ id: string; projectId: string }>(await run("create_board", { name: "Retro" }));
    expect(board).toMatchObject({ id: "retro", projectId: "default" });
    expect(statuses).toEqual([`draugh=draugh main @ ${host}`, `draugh=draugh retro @ ${host}`]);

    const onRetro = await run("write_card", { id: "note", kind: "md", content: "# on retro" });
    expect(onRetro.details).toMatchObject({ activeBoard: "retro" });
    await run("write_card", { id: "main-note", kind: "md", content: "# on main", boardId: "main" });
    const idsOn = async (params: Record<string, unknown>) =>
      jsonOf<{ cards: ReadonlyArray<CardView> }>(await run("board_snapshot", params)).cards.map((card) => card.id);
    expect(await idsOn({})).toEqual(["note"]);
    expect(await idsOn({ boardId: "main" })).toEqual(["main-note"]);
    expect(await idsOn({ since: 999 })).toEqual([]);

    const quiet = jsonOf<{ id: string }>(
      await run("create_board", { name: "Side", id: "side", projectId: "default", activate: false }),
    );
    expect(quiet.id).toBe("side");
    expect(statuses).toHaveLength(2);

    const workspace = jsonOf<{ boards: ReadonlyArray<{ id: string; settled: boolean }> }>(await run("list_projects"));
    expect(workspace.boards.map((b) => b.id).sort()).toEqual(["main", "retro", "side"]);
    expect(jsonOf<{ id: string; name: string }>(await run("rename_board", { name: "Look back" }))).toMatchObject({
      id: "retro",
      name: "Look back",
    });
    expect(jsonOf<{ id: string; settled: boolean }>(await run("settle_board"))).toMatchObject({
      id: "retro",
      settled: true,
    });
    expect(jsonOf<{ id: string; settled: boolean }>(await run("settle_board", { boardId: "side" }))).toMatchObject({
      id: "side",
      settled: true,
    });
    expect(
      jsonOf<{ id: string; settled: boolean }>(await run("settle_board", { boardId: "side", settled: false })),
    ).toMatchObject({ id: "side", settled: false });
    await expect(run("board_snapshot", { boardId: "nope" })).rejects.toThrow(
      "Draugh GET /v1/board failed: not_found: Board nope not found.",
    );
  });

  it("sends the bearer token only when one is configured, and says how to fix an unreachable server", async () => {
    const draugh = await startDraugh();
    const { ctx } = makeContext(tempDir());
    const anonymous = loadExtension({ DRAUGH_URL: draugh.url });
    const asHuman = jsonOf<CardView>(
      await anonymous.run("draugh_write_card", { id: "a", kind: "md", content: "# A" }, ctx),
    );
    expect(asHuman).toMatchObject({ id: "a", rev: 1 });

    const forged = loadExtension({ DRAUGH_URL: draugh.url, DRAUGH_TOKEN: "forged" });
    await expect(forged.run("draugh_board_snapshot", {}, ctx)).rejects.toThrow(
      "Draugh GET /v1/board failed: unauthorized: invalid or revoked bearer token; enroll again",
    );

    const [server] = listening.splice(0);
    await new Promise((done) => server?.close(done));
    await expect(anonymous.run("draugh_board_snapshot", {}, ctx)).rejects.toThrow(
      new RegExp(
        `^Draugh is not reachable at ${draugh.url}\\. Start it with "draugh serve" or set DRAUGH_URL \\(.+\\)\\.$`,
      ),
    );
  });

  it("hides resolved marks from read_annotations unless asked", async () => {
    const { run, url } = await connect();
    await run("write_card", { id: "a", kind: "md", content: "# A" });
    const markId = await leaveMark(url, "a", "done already");
    await postJson(`${url}/v1/marks/${markId}/resolve`, {});
    const marksOf = async (params: Record<string, unknown>) =>
      jsonOf<{ marks: ReadonlyArray<{ id: string }> }>(await run("read_annotations", params)).marks.map((m) => m.id);
    expect(await marksOf({})).toEqual([]);
    expect(await marksOf({ includeResolved: false })).toEqual([]);
    expect(await marksOf({ includeResolved: true })).toEqual([markId]);
  });
});

describe("extensions/draugh request shape", () => {
  it("sends card writes as JSON scoped by X-Desk-Board, with no bearer header when no token is set", async () => {
    const { sent } = await startEcho();
    const created = await sent({}, "write_card", { id: "my plan", kind: "md", content: "# Plan", boardId: "side" });
    expect(created).toMatchObject({ method: "PUT", url: "/v1/cards/my%20plan" });
    expect(created.headers).toMatchObject({ "x-desk-board": "side", "content-type": "application/json" });
    expect(created.headers).not.toHaveProperty("authorization");
    expect(created.headers).not.toHaveProperty("x-exedev-authorization");
    expect(created.json()).toEqual({
      kind: "md",
      content: "# Plan",
      baseVersion: null,
      idempotencyKey: expect.stringMatching(UUID),
    });

    const updated = await sent(
      { DRAUGH_TOKEN: "tok_1", DRAUGH_EXE_DEV_TOKEN: "exe_1", DRAUGH_BOARD: "retro" },
      "write_card",
      {
        id: "plan",
        kind: "html",
        content: "<p>hi</p>",
        baseVersion: "sha256:abc",
        idempotencyKey: "k1",
        title: "Plan",
        kits: ["issues"],
      },
    );
    expect(updated.headers).toMatchObject({
      authorization: "Bearer tok_1",
      "x-exedev-authorization": "Bearer exe_1",
      "x-desk-board": "retro",
    });
    expect(updated.json()).toEqual({
      kind: "html",
      content: "<p>hi</p>",
      baseVersion: "sha256:abc",
      idempotencyKey: "k1",
      title: "Plan",
      kits: ["issues"],
    });
  });

  it("maps each board tool onto its route, method, query, and body", async () => {
    const { sent } = await startEcho();
    const route = async (name: string, params: Record<string, unknown> = {}) => {
      const request = await sent({}, name, params);
      expect(request.headers["x-desk-board"], name).toBe("main");
      return requestLine(request);
    };
    expect(await route("board_snapshot")).toBe("GET /v1/board");
    expect(await route("board_snapshot", { since: 4 })).toBe("GET /v1/board?since=4");
    expect(await route("read_card", { id: "a b" })).toBe("GET /v1/cards/a%20b");
    expect(await route("read_card", { id: "a", raw: false })).toBe("GET /v1/cards/a");
    expect(await route("read_card", { id: "a", raw: true })).toBe("GET /v1/cards/a?raw=1");
    expect(await route("place_card", { id: "a b", x: 1, heightMode: "auto" })).toBe(
      'PATCH /v1/cards/a%20b/frame {"x":1,"heightMode":"auto"}',
    );
    expect(await route("fork_card", { sourceId: "a b", id: "v2", idempotencyKey: "f1" })).toBe(
      'POST /v1/cards/a%20b/fork {"id":"v2","idempotencyKey":"f1"}',
    );
    const matrix = { instances: [{ values: { size: "sm" } }], columns: 1, idempotencyKey: "i1" };
    expect(await route("create_instances", { sourceId: "a b", ...matrix })).toBe(
      `POST /v1/cards/a%20b/instances ${JSON.stringify(matrix)}`,
    );
    expect((await sent({}, "fork_card", { sourceId: "a" })).json()).toEqual({
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(await route("connect_cards", { from: "a", to: "b", action: "connect", routing: "elbow" })).toBe(
      'POST /v1/edges {"from":"a","to":"b","routing":"elbow"}',
    );
    expect(await route("connect_cards", { from: "a", to: "b" })).toBe('POST /v1/edges {"from":"a","to":"b"}');
    expect(await route("connect_cards", { from: "a", to: "b", action: "disconnect" })).toBe(
      'DELETE /v1/edges {"from":"a","to":"b"}',
    );
    expect(await route("mutate_canvas", { deleteShapeIds: ["sh-1"] })).toBe(
      'PATCH /v1/board/canvas {"deleteShapeIds":["sh-1"]}',
    );
    expect(await route("read_annotations")).toBe("GET /v1/annotations");
    expect(await route("read_annotations", { cardId: "a", includeResolved: true })).toBe(
      "GET /v1/annotations?cardId=a&includeResolved=1",
    );
    expect(await route("list_marks")).toBe("GET /v1/marks?status=open");
    expect(await route("list_marks", { cursor: "" })).toBe("GET /v1/marks?status=open&cursor=");
    expect(await route("list_marks", { cursor: "abc" })).toBe("GET /v1/marks?status=open&cursor=abc");
    expect(await route("list_marks", { authorKind: "human" })).toBe("GET /v1/marks?status=open&authorKind=human");
    expect(await route("list_marks", { status: "all", cardId: "a", since: 3, limit: 5 })).toBe(
      "GET /v1/marks?status=all&cardId=a&since=3&limit=5",
    );
    expect(await route("get_mark_crop", { id: "m1" })).toBe("GET /v1/marks/m1/crop.png");
    expect(await route("ack_mark", { id: "m 1", status: "seen", body: "on it" })).toBe(
      'POST /v1/marks/m%201/reply {"status":"seen","body":"on it"}',
    );
    const claim = { action: "claim", target: { kind: "card", id: "a" } };
    expect(await route("reserve_card", claim)).toBe(`POST /v1/reservations ${JSON.stringify(claim)}`);
    expect(await route("reserve_card", { action: "list" })).toBe("GET /v1/reservations");
    expect(await route("focus_viewport", { cardId: "a" })).toBe('POST /v1/viewport/focus {"cardId":"a"}');
  });

  it("keeps workspace tools off the active board, so a stale DRAUGH_BOARD cannot break them", async () => {
    const { sent } = await startEcho();
    const env = { DRAUGH_BOARD: "ghost board" };
    const route = async (name: string, params: Record<string, unknown> = {}) => {
      const request = await sent(env, name, params);
      expect(request.headers, name).not.toHaveProperty("x-desk-board");
      return requestLine(request);
    };
    expect(await route("get_design_guide")).toBe("GET /guide");
    expect(await route("list_projects")).toBe("GET /v1/workspace");
    expect(await route("create_board", { name: "Retro", activate: false })).toBe(
      'POST /v1/boards {"projectId":"default","name":"Retro"}',
    );
    expect(await route("create_board", { name: "Retro", projectId: "work", id: "r1" })).toBe(
      'POST /v1/boards {"projectId":"work","name":"Retro","id":"r1"}',
    );
    expect(await route("rename_board", { name: "New" })).toBe('PATCH /v1/boards/ghost%20board {"name":"New"}');
    expect(await route("rename_board", { boardId: "side", name: "New" })).toBe('PATCH /v1/boards/side {"name":"New"}');
    expect(await route("settle_board")).toBe('PATCH /v1/boards/ghost%20board {"settled":true}');
    expect(await route("settle_board", { boardId: "side", settled: false })).toBe(
      'PATCH /v1/boards/side {"settled":false}',
    );
    expect((await sent(env, "board_snapshot")).headers["x-desk-board"]).toBe("ghost board");
  });

  it("uploads raw bytes with the asset's content type and the bearer token", async () => {
    const { sent, ctx } = await startEcho();
    writeFileSync(join(ctx.cwd, "clip.MOV"), "movie-bytes");
    const inferred = await sent({ DRAUGH_TOKEN: "tok_1" }, "upload_asset", { path: "@clip.MOV" });
    expect(inferred).toMatchObject({ method: "POST", url: "/v1/assets" });
    expect(inferred.headers).toMatchObject({ authorization: "Bearer tok_1", "content-type": "video/quicktime" });
    expect(inferred.body.toString("utf8")).toBe("movie-bytes");
    const explicit = await sent({}, "upload_asset", { path: "clip.MOV", contentType: "video/mp4" });
    expect(explicit.headers["content-type"]).toBe("video/mp4");
    expect(explicit.headers).not.toHaveProperty("authorization");
  });

  it.each([
    [{ status: 502, body: "boom" }, "Draugh GET /v1/workspace failed: HTTP 502"],
    [{ status: 500, body: '{"oops":true}' }, "Draugh GET /v1/workspace failed: HTTP 500"],
    [{ status: 500, body: '{"error":{"code":"internal","message":7}}' }, "Draugh GET /v1/workspace failed: HTTP 500"],
    [
      {
        status: 400,
        body: '{"error":{"code":"bad_request","message":"two things","issues":[{"path":"a","message":"x"},{"path":"b","message":"y"}]}}',
      },
      "Draugh GET /v1/workspace failed: bad_request: two things [a: x] [b: y]",
    ],
    [
      { status: 409, body: '{"error":{"code":"conflict","message":"card is gone","currentBaseVersion":null}}' },
      "Draugh GET /v1/workspace failed: conflict: card is gone Current baseVersion: none. Call draugh_read_card before you retry.",
    ],
  ])("turns the failure %j into one actionable message", async (reply, message) => {
    const { url, ctx } = await startEcho(reply);
    const failure = await loadExtension({ DRAUGH_URL: url })
      .run("draugh_list_projects", {}, ctx)
      .catch((error: unknown) => error);
    expect(failure).toEqual(new Error(message));
  });
});
