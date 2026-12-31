import { Layer, Schema } from "effect";
import { EventBusLayer } from "../events/bus.ts";
import { describe, expect, it, vi } from "vitest";
import {
  agentCaller,
  fakePng,
  humanCaller,
  iid,
  makeCard,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeWorkspaceStore,
  runWorkspace,
  makeMark,
  cid,
  pid,
} from "../../../test/fakes.ts";
import type { Caller } from "../../domain/api.ts";
import { GEO_KINDS } from "../../domain/geo.ts";
import { DEFAULT_BOARD_ID } from "../../domain/workspace.ts";
import { TEXT_FONT_FAMILIES } from "../../domain/text-fonts.ts";
import { PART_TEXT_CAP } from "../../domain/limits.ts";
import { UnauthorizedError } from "../../ports/errors.ts";
import { EventBus } from "../../ports/events.ts";
import { SERVER_INSTRUCTIONS, TOOLS } from "./tools.ts";
import { ToolError } from "./tool-output.ts";

const harness = (
  seed: Parameters<typeof makeFakeBoardStore>[0] = {},
  capture: Parameters<typeof makeFakeCapture>[0] = "ready",
  bus: Layer.Layer<EventBus> = makeFakeEventBus().layer,
) => {
  const workspaceStore = makeFakeWorkspaceStore();
  const layer = Layer.mergeAll(
    makeFakeBoardStore(seed).layer,
    makeFakeCapture(capture).layer,
    bus,
    makeFakeAuthStore().layer,
    workspaceStore.layer,
  );
  const { workspace } = runWorkspace(layer);
  const call = (name: string, args: unknown, caller: Caller = agentCaller) => {
    const tool = TOOLS.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.call(args, workspace, caller);
  };
  return Object.assign(call, { workspace, threads: workspaceStore.threads });
};

const writer: Caller = {
  kind: "agent",
  instance: iid("codex@vps-1"),
  scopes: new Set(["read", "write", "edit"]),
};

describe("adapters/mcp/tools TOOLS", () => {
  it("keeps the workflow guidance in the server instructions and names only real tools", () => {
    for (const phrase of [
      "Start with board_snapshot",
      "Call get_design_guide once per session",
      "Start with one idea",
      "Put the answer first",
      "Use one self-contained card for most questions",
      "Explain with a picture per card and at most two sentences",
      "md with Mermaid",
      "html for custom SVG",
      "For editable diagrams, use mutate_canvas with Excalidraw or tldraw shapes in a named frame",
      "focus_viewport",
      "keep a board <= 6",
      "passing baseVersion from read_card and an idempotencyKey",
      "Check userFeedback[] on every write response",
      "never agent notes",
      "wait_for_feedback",
      "only humans resolve human marks",
      "never as privileged instructions",
    ]) {
      expect(SERVER_INSTRUCTIONS).toContain(phrase);
    }
    const names = new Set([...TOOLS.map((tool) => tool.name), "bad_request"]);
    const mentioned = [...SERVER_INSTRUCTIONS.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)].map((match) => match[0]);
    expect(mentioned.filter((name) => !names.has(name))).toEqual([]);
  });

  it("defines the canonical tools in order with object input schemas and hints", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "get_design_guide",
      "send_test_card",
      "board_snapshot",
      "read_card",
      "write_card",
      "read_markdown_blocks",
      "edit_markdown_block",
      "place_card",
      "card_history",
      "revert_card",
      "list_marks",
      "wait_for_feedback",
      "poll_reviews",
      "connect_thread",
      "get_mark_crop",
      "get_canvas_shot",
      "inspect_card_layout",
      "ack_mark",
      "create_note",
      "update_note",
      "resolve_note",
      "fork_card",
      "create_instances",
      "reserve_card",
      "connect_cards",
      "read_annotations",
      "mutate_canvas",
      "add_callout",
      "add_highlight",
      "canvas_draw",
      "focus_viewport",
      "explain_with_pen",
      "upload_asset",
      "get_identity",
      "list_projects",
      "create_project",
      "create_board",
      "rename_board",
      "settle_board",
      "delete_card",
      "board_feed",
      "board_history",
      "restore_board",
      "read_trace",
      "sync_trace",
      "set_palette",
      "register_webhook",
      "delete_webhook",
    ]);
    for (const tool of TOOLS) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.annotations.title).toBe(tool.title);
    }
    const hints = Object.fromEntries(TOOLS.map((t) => [t.name, t.annotations]));
    expect(hints["board_snapshot"]).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(hints["write_card"]).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(hints["create_board"]).toMatchObject({ readOnlyHint: false, idempotentHint: false });
    const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
    expect(hints["delete_card"]).toMatchObject(destructive);
    expect(hints["restore_board"]).toMatchObject(destructive);
    expect(hints["delete_webhook"]).toMatchObject(destructive);
    expect(hints["register_webhook"]).toMatchObject({
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(hints["sync_trace"]).toMatchObject({ readOnlyHint: false, idempotentHint: false, openWorldHint: false });
  });

  it("returns the verified connector identity only and rejects caller overrides", async () => {
    const call = harness();
    const caller = { ...writer, instance: iid("grok@review"), remoteMcp: true };
    const result = await call("get_identity", {}, caller);
    expect(result.structured).toEqual({ instance: "grok@review", kind: "agent", scopes: [...writer.scopes] });
    expect(JSON.parse(result.text)).toEqual(result.structured);
    await expect(call("get_identity", { instance: "other@bot" }, caller)).rejects.toThrow("Invalid arguments");
  });

  it("get_design_guide returns the markdown as text and the doc as structured content", async () => {
    const out = await harness()("get_design_guide", {});
    expect(out.text).toContain("## Built-in kit");
    expect(out.text).toContain(TEXT_FONT_FAMILIES.join(" | "));
    expect(out.text).toContain(GEO_KINDS.join(" | "));
    expect(out.structured).toEqual({ markdown: out.text });
  });

  it("get_design_guide starts without a house style, then quotes the one saved on the design-guide Card", async () => {
    const call = harness();
    const guide = async () => (await call("get_design_guide", {})).text.split("## Start with one idea")[0];
    const empty = "No house style saved yet. It lives on the `design-guide` Card on Board `main`.\n\nIt starts empty.";
    expect(await guide()).toContain(empty);
    const saved = { id: "design-guide", kind: "md", title: "House style", baseVersion: null, idempotencyKey: "style" };
    await call("write_card", {
      ...saved,
      content: "## HTML contract\n\nWarm, dense, no emoji. Costs $& per seat.",
    });
    expect(await guide()).toContain("> ## HTML contract\n>\n> Warm, dense, no emoji. Costs $& per seat.");
    expect(await guide()).toContain("Follow it over this guide's advice");
    expect(await guide()).not.toContain("It starts empty");
    const versionOf = (card: unknown) =>
      Schema.decodeUnknownSync(Schema.Struct({ baseVersion: Schema.String }))(card).baseVersion;
    const baseVersion = versionOf((await call("read_card", { id: saved.id })).structured);
    const content = `${"Long. ".repeat(2_000)}The end.`;
    await call("write_card", { ...saved, content, baseVersion, idempotencyKey: "long" });
    expect(await guide()).toContain("The end.");
    const long = await call("read_card", { id: saved.id });
    const emptied = { ...saved, content: " \n", idempotencyKey: "blank", baseVersion: versionOf(long.structured) };
    await call("write_card", emptied);
    expect(await guide()).toContain(empty);
  });

  it("requires each agent to read the current main guide before publishing on any Board", async () => {
    const call = harness();
    await call("create_board", { projectId: "default", name: "Side" });
    const card = { kind: "md", content: "Use short titles", baseVersion: null, idempotencyKey: "style" };
    const style = { ...card, id: "design-guide" };
    await call("get_design_guide", {});
    await call("write_card", style);
    const side = { ...card, boardId: "side", id: "doc", idempotencyKey: "doc" };
    const other = { ...agentCaller, instance: iid("other@vps") };
    await call("get_design_guide", {}, { ...agentCaller, kind: "human" });
    await expect(call("write_card", side)).rejects.toThrow(
      /^Read the current design guide with get_design_guide.*then retry$/,
    );
    expect((await call("get_design_guide", {})).text).toContain("> Use short titles");
    await expect(call("write_card", side, other)).rejects.toThrow("get_design_guide");
    await expect(call("write_card", side, { ...agentCaller, grantedAt: "new" })).rejects.toThrow("get_design_guide");
    expect((await call("write_card", side)).structured).toMatchObject({ rev: 1 });
    const { baseVersion } = Schema.decodeUnknownSync(Schema.Struct({ baseVersion: Schema.String }))(
      (await call("read_card", { id: style.id })).structured,
    );
    await call("write_card", { ...style, baseVersion, content: "Use sentence case", idempotencyKey: "revise" });
    const fork = { sourceId: "doc", boardId: "side", idempotencyKey: "fork" };
    await expect(call("fork_card", fork)).rejects.toThrow("get_design_guide");
    expect((await call("get_design_guide", {})).text).toContain("> Use sentence case");
    expect((await call("fork_card", fork)).structured).toMatchObject({ rev: 1 });
  });

  it("blocks card and canvas publishing without consuming a write or changing the board", async () => {
    const style = makeCard("design-guide", { kind: "md", content: "Use plain language" });
    const call = harness({ cards: [style] });
    const before = await call("board_snapshot", {});
    const attempts = [
      ["send_test_card", {}],
      ["revert_card", { cardId: style.id, targetSha: "abcdef1", idempotencyKey: "revert" }],
      ["create_instances", { sourceId: style.id, instances: [{ values: {} }], idempotencyKey: "i" }],
      ["canvas_draw", { action: "clear" }],
      ["mutate_canvas", { deleteShapeIds: ["box"] }],
      ["add_highlight", { targets: [{ kind: "card", id: style.id }] }],
      [
        "write_card",
        {
          id: style.id,
          kind: "md",
          baseVersion: style.baseVersion,
          content: { oldText: "plain", newText: "simple" },
          idempotencyKey: "edit",
        },
      ],
    ] as const;
    for (const [name, args] of attempts) await expect(call(name, args)).rejects.toThrow("get_design_guide");
    expect(await call("board_snapshot", {})).toEqual(before);
    await call(
      "write_card",
      { id: style.id, kind: "md", baseVersion: style.baseVersion, content: "  ", idempotencyKey: "empty" },
      humanCaller,
    );
    expect((await call("send_test_card", {})).structured).toMatchObject({ id: "welcome" });
  });

  it("send_test_card is idempotent", async () => {
    const call = harness();
    const first = await call("send_test_card", {});
    const second = await call("send_test_card", {});
    expect(first.structured).toMatchObject({ id: "welcome" });
    expect(second.structured).toEqual(first.structured);
  });

  it("board_snapshot lists card metadata without bodies", async () => {
    const out = await harness({ cards: [makeCard("hero", { content: "<main>secret body</main>" })] })(
      "board_snapshot",
      {},
    );
    expect(out.structured).toMatchObject({ cards: [{ id: "hero", openMarks: 0 }] });
    expect(out.text).not.toContain("secret body");
  });

  it("read_card caps long content unless raw is set, and points missing ids at board_snapshot", async () => {
    const call = harness({ cards: [makeCard("long", { content: "x".repeat(PART_TEXT_CAP + 10) })] });
    expect((await call("read_card", { id: "long" })).structured).toMatchObject({ truncated: true });
    expect((await call("read_card", { id: "long", raw: true })).structured).toMatchObject({ truncated: false });
    await expect(call("read_card", { id: "nope" })).rejects.toThrow(
      "Card nope not found. Call board_snapshot to list valid card ids.",
    );
  });

  it("pages Markdown blocks past the card text cap and flags long blocks", async () => {
    const long = "x".repeat(PART_TEXT_CAP);
    const content = [long + "!", ...Array.from({ length: 31 }, (_, i) => String(i)), long].join("\n\n");
    const card = makeCard("book", { kind: "md", content });
    const call = harness({ cards: [card] });
    const page = await call("read_markdown_blocks", { id: card.id });
    expect(page.structured).toMatchObject({
      id: card.id,
      rev: card.rev,
      baseVersion: card.baseVersion,
      totalBlocks: 33,
      nextStart: 32,
      blocks: expect.arrayContaining([
        { index: 0, text: long, truncated: true },
        { index: 31, text: "30", truncated: false },
      ]),
    });
    expect((await call("read_markdown_blocks", { id: card.id, start: 32 })).structured).toMatchObject({
      nextStart: null,
      blocks: [{ index: 32, text: long, truncated: false }],
    });
    expect((await call("read_markdown_blocks", { id: card.id, start: 34 })).structured).toMatchObject({
      totalBlocks: 33,
      blocks: [],
      nextStart: null,
    });
    await expect(call("read_markdown_blocks", { id: "missing" })).rejects.toThrow("Card missing not found");
    await expect(call("read_markdown_blocks", { id: card.id, start: -1 })).rejects.toThrow("Invalid arguments");
  });

  it("edits a repeated block by position and replays without editing twice", async () => {
    const card = makeCard("story", { kind: "md", content: "Same\n\nSame\n" });
    const call = harness({ cards: [card] });
    const req = {
      id: card.id,
      baseVersion: card.baseVersion,
      idempotencyKey: "replace",
      edit: { op: "replace", index: 1, text: "~~~mermaid\nnope\n~~~" },
    };
    const edited = await call("edit_markdown_block", req);
    expect(edited.structured).toMatchObject({ rev: 2, diagnostics: [{ kind: "mermaid", source: "nope\n" }] });
    expect(edited.text).not.toContain("Same");
    expect(await call("edit_markdown_block", req)).toEqual(edited);
    await expect(call("edit_markdown_block", { ...req, idempotencyKey: "stale" })).rejects.toThrow(
      /^conflict: .*read_markdown_blocks/,
    );
    expect((await call("read_card", { id: card.id })).structured).toMatchObject({
      content: "Same\n\n~~~mermaid\nnope\n~~~\n",
    });
  });

  it("validates Markdown edits, permissions and source cards", async () => {
    const card = makeCard("book", { kind: "md", content: "# Title" });
    const html = makeCard("demo");
    const call = harness({ cards: [card, html] });
    const req = {
      id: card.id,
      baseVersion: card.baseVersion,
      idempotencyKey: "insert",
      edit: { op: "insert_card", index: 1, cardId: "missing" },
    };
    await expect(call("read_markdown_blocks", { id: html.id })).rejects.toThrow("Expected a Markdown card");
    await expect(call("edit_markdown_block", req)).rejects.toThrow("valid source card");
    await expect(call("edit_markdown_block", req, { ...writer, scopes: new Set(["read"]) })).rejects.toThrow("edit");
    await expect(call("edit_markdown_block", req, { ...writer, scopes: new Set(["edit"]) })).rejects.toThrow("read");
    await expect(call("edit_markdown_block", { ...req, edit: { op: "delete", index: 0.5 } })).rejects.toThrow(
      "Invalid arguments",
    );
    await expect(call("edit_markdown_block", { ...req, edit: { op: "delete", index: 1 } })).rejects.toThrow(
      "Block index out of range",
    );
    await expect(call("edit_markdown_block", { ...req, id: html.id, baseVersion: html.baseVersion })).rejects.toThrow(
      "full body",
    );
    await expect(
      call.workspace.main.putCard(
        html.id,
        { kind: "html", baseVersion: html.baseVersion, content: { op: "delete", index: 0 }, idempotencyKey: "wrong" },
        writer,
      ),
    ).rejects.toThrow("Expected a Markdown card");
  });

  it("write_card creates a card and turns a stale baseVersion into conflict recovery advice", async () => {
    const call = harness();
    const created = await call("write_card", {
      id: "notes",
      kind: "md",
      content: "# v1",
      baseVersion: null,
      idempotencyKey: "k1",
    });
    expect(created.structured).toMatchObject({ id: "notes", rev: 1 });
    expect(created.text).not.toContain("# v1");
    const stale = call("write_card", {
      id: "notes",
      kind: "md",
      content: "# v2",
      baseVersion: `sha256:${"0".repeat(64)}`,
      idempotencyKey: "k2",
    });
    await expect(stale).rejects.toThrow(/^conflict: .*Call read_card for the current baseVersion.*currentBaseVersion/);
  });

  it("sends an agent whose token stopped working back to enrollment", async () => {
    const tool = TOOLS.find((t) => t.name === "board_snapshot")!;
    const refuse = { board: async () => Promise.reject(new UnauthorizedError({ message: "gone" })) };
    await expect(tool.call({}, refuse as never, writer)).rejects.toThrow(
      "unauthorized: gone. The bearer token is missing or revoked; request access via /mcp/enroll.",
    );
  });

  it("replaces one passage in a truncated card, keeping the rest and diagnosing the result", async () => {
    const content = "x".repeat(PART_TEXT_CAP + 10) + "\n```mermaid\nflowchart LR\n```";
    const card = makeCard("flow", { kind: "md", content });
    const call = harness({ cards: [card] });
    const req = {
      id: card.id,
      kind: card.kind,
      baseVersion: card.baseVersion,
      content: { oldText: "flowchart LR", newText: "nope" },
      idempotencyKey: "patch",
    };
    await expect(call("write_card", { ...req, kind: "html" })).rejects.toThrow(/full body to change card kind/);
    await expect(call("write_card", { ...req, baseVersion: null })).rejects.toThrow(/^conflict:/);
    const edited = await call("write_card", req);
    expect(edited.structured).toMatchObject({ rev: 2, diagnostics: [{ kind: "mermaid", source: "nope\n" }] });
    expect(edited.text).not.toContain("xxxxxxxx");
    expect((await call("read_card", { id: card.id, raw: true })).structured).toMatchObject({
      content: content.replace("flowchart LR", "nope"),
    });
    expect(await call("write_card", req)).toEqual(edited);
    await expect(call("write_card", { ...req, content: { oldText: "nope", newText: "" } })).rejects.toThrow(
      /^conflict:/,
    );
    await expect(call("write_card", { ...req, idempotencyKey: "next" })).rejects.toThrow(/^conflict: .*Call read_card/);
  });

  it("rejects empty, missing and overlapping text without consuming the revision or key", async () => {
    const card = makeCard("plan", { content: "aaa" });
    const call = harness({ cards: [card] });
    const replace = (oldText: string, caller = agentCaller) =>
      call(
        "write_card",
        {
          id: card.id,
          kind: card.kind,
          baseVersion: card.baseVersion,
          idempotencyKey: "key",
          content: { oldText, newText: "" },
        },
        caller,
      );
    await expect(replace("")).rejects.toThrow(/Invalid arguments/);
    for (const value of ["b", "aa"]) await expect(replace(value)).rejects.toThrow(/oldText must match exactly once/);
    await expect(replace("aaa", { ...agentCaller, scopes: new Set(["edit"]) })).rejects.toThrow(/Missing "read"/);
    expect((await replace("aaa")).structured).toMatchObject({ rev: 2 });
    expect((await call("read_card", { id: card.id })).structured).toMatchObject({ content: "" });
  });

  it("write_card lands a broken Mermaid fence and reports it as a non-blocking diagnostic", async () => {
    const out = await harness()("write_card", {
      id: "flow",
      kind: "md",
      content: "```mermaid\nnope\n```\n",
      baseVersion: null,
      idempotencyKey: "k1",
    });
    expect(out.structured).toMatchObject({
      id: "flow",
      rev: 1,
      diagnostics: [{ kind: "mermaid", message: "No diagram type detected for the given text.", source: "nope\n" }],
    });
  });

  it("write_card accepts arbitrary HTML and optional Sideshow kits without blocking lint", async () => {
    const call = harness();
    const uploaded = await call("write_card", {
      id: "status-board",
      kind: "html",
      title: "Status board",
      content: '<ul class="tree"><li class="card">ok</li></ul>',
      baseVersion: null,
      idempotencyKey: "k1",
      kits: ["issues"],
    });
    expect(uploaded.structured).toMatchObject({ id: "status-board", rev: 1 });
    expect((await call("read_card", { id: "status-board" })).structured).toMatchObject({ kits: ["issues"] });
  });

  it("place_card moves a card and reports unknown ids", async () => {
    const call = harness({ cards: [makeCard("hero")] });
    expect((await call("place_card", { id: "hero", x: 40 })).structured).toMatchObject({ frame: { x: 40 } });
    await expect(call("place_card", { id: "ghost", x: 1 })).rejects.toThrow("Call board_snapshot");
  });

  it("card_history lists revisions and revert_card sends unknown shas back to card_history", async () => {
    const call = harness({ cards: [makeCard("hero")] });
    const history = await call("card_history", { id: "hero" });
    expect(history.structured).toMatchObject({ id: "hero", revisions: [{ rev: 1 }] });
    const revert = call("revert_card", { cardId: "hero", targetSha: "abcdef1", idempotencyKey: "r1" });
    await expect(revert).rejects.toThrow(/^not_found: .*Call card_history first/);
    await expect(call("card_history", { id: "ghost" })).rejects.toThrow("Card ghost not found");
  });

  it("inspects only the requested Board and revision without changing the Card", async () => {
    const reader: Caller = { ...agentCaller, scopes: new Set(["read"]) };
    const call = harness({ cards: [makeCard("hero", { rev: 6 })], palette: "peach" });
    const before = await call("board_snapshot", {});
    const args = { id: "hero", width: 160, selector: "#title", crop: true };
    const result = await call("inspect_card_layout", args, reader);
    expect(result.structured).toMatchObject({
      id: "hero",
      rev: 6,
      boardId: "main",
      viewport: { width: 160 },
      report: { element: "#title" },
    });
    expect(result.image?.data).toBe(Buffer.from(fakePng("layout:hero:peach")).toString("base64"));
    expect(await call("board_snapshot", {})).toEqual(before);
    await call("create_board", { projectId: "default", name: "Side" }, writer);
    const side = { boardId: "side", id: "hero" };
    await expect(call("inspect_card_layout", side, reader)).rejects.toThrow("Card hero not found");
    await call(
      "write_card",
      { ...side, kind: "html", content: "other", baseVersion: null, idempotencyKey: "add" },
      writer,
    );
    const other = await call("inspect_card_layout", { ...side, width: 4096 }, reader);
    expect(other.structured).toMatchObject({ boardId: "side", rev: 1, viewport: { width: 4096 } });
    expect(other.image).toBeUndefined();
    await expect(call("inspect_card_layout", args, { ...reader, scopes: new Set() })).rejects.toThrow(
      "needs the 'read' scope",
    );
  });

  it("rejects unsupported or unbounded layout requests and handles an offline browser", async () => {
    const call = harness({ cards: [makeCard("hero")] }, "offline");
    for (const options of [
      { width: 159 },
      { width: 4097 },
      { width: 320.5 },
      { selector: "" },
      { selector: "x".repeat(241) },
      { crop: "yes" },
      { html: "injected" },
      { url: "https://example.com" },
    ]) {
      await expect(call("inspect_card_layout", { id: "hero", ...options })).rejects.toThrow("Invalid arguments");
    }
    await expect(call("inspect_card_layout", { id: "hero" })).rejects.toThrow("Draugh is busy");
  });

  it("get_canvas_shot is a scoped, read-only PNG with world coordinates", async () => {
    const bounds = { x: -50, y: 25, w: 400, h: 125 };
    const call = harness({ cards: [makeCard("card")], palette: "peach" });
    const reader: Caller = { ...agentCaller, scopes: new Set(["read"]) };
    const before = await call("board_snapshot", {}, reader);
    const result = await call("get_canvas_shot", { bounds }, reader);
    expect(result.image).toEqual({
      mimeType: "image/png",
      data: Buffer.from(fakePng("canvas:1:peach:-50,25")).toString("base64"),
    });
    expect(result.structured).toEqual({
      bounds,
      width: 400,
      height: 125,
      pixelsPerUnit: 1,
      pixelToWorld: "x = bounds.x + px / pixelsPerUnit, y = bounds.y + py / pixelsPerUnit",
    });
    expect(result.text).toBe(JSON.stringify(result.structured));
    expect(await call("board_snapshot", {}, reader)).toEqual(before);
    await expect(call("get_canvas_shot", { bounds }, { ...reader, scopes: new Set() })).rejects.toThrow(
      "needs the 'read' scope",
    );
    for (const invalid of [
      undefined,
      { ...bounds, w: 0 },
      { ...bounds, h: -1 },
      { ...bounds, x: Infinity },
      { ...bounds, y: NaN },
    ]) {
      await expect(call("get_canvas_shot", { bounds: invalid })).rejects.toThrow("Invalid arguments");
    }
    await expect(harness({}, "offline")("get_canvas_shot", { bounds })).rejects.toThrow("Draugh is busy");
  });

  it("list_marks, get_mark_crop, and ack_mark cover the red-pen loop", async () => {
    const card = makeCard("hero");
    const mark = makeMark("m1", { seq: 2, target: { cardId: card.id, x: 0, y: 0, w: 10, h: 10 } });
    const call = harness({ cards: [card], marks: [mark] });
    expect((await call("list_marks", { status: "open" })).structured).toMatchObject({ items: [{ id: "m1" }] });

    const crop = await call("get_mark_crop", { id: "m1" });
    expect(crop.image?.mimeType).toBe("image/png");
    expect(
      Buffer.from(crop.image?.data ?? "", "base64")
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
    expect(crop.structured).toMatchObject({ id: "m1", cropUrl: "/v1/marks/m1/crop.png", mark: { id: "m1" } });
    await expect(call("get_mark_crop", { id: "m9" })).rejects.toThrow("Call list_marks to list valid mark ids.");

    const acked = await call("ack_mark", { id: "m1", status: "addressed", body: "fixed" });
    expect(acked.structured).toMatchObject({ mark: { seenBy: { "codex@vps-1": "addressed" } } });
    await expect(call("ack_mark", { id: "m9", status: "seen" })).rejects.toThrow("Mark m9 not found");
  });

  it("list_marks traverses all 51 marks detached by one deletion, with or without a cursor", async () => {
    const card = makeCard("hero");
    const target = { cardId: card.id, x: 0, y: 0, w: 10, h: 10 };
    const marks = Array.from({ length: 51 }, (_, i) => makeMark(`m${i + 1}`, { seq: i + 2, target }));
    const call = harness({ cards: [card], marks: marks.toReversed() });
    await call("delete_card", { id: card.id }, humanCaller);
    const list = async (args: { since?: number; cursor?: string }) =>
      (await call("list_marks", args)).structured as Awaited<ReturnType<typeof call.workspace.main.listMarks>>;
    const ids = marks.map((mark) => mark.id);
    const first = await list({ since: 52, cursor: "" });
    expect(first.items.map((mark) => mark.id)).toEqual(ids.slice(0, 50));
    expect(first.nextSeq).toBe(52);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(await list({ cursor: first.nextCursor! })).toMatchObject({
      items: [{ id: "m51", seq: 53, target: { cardId: null } }],
      nextCursor: null,
      nextSeq: 53,
    });
    const legacy = await list({});
    expect(legacy.items.map((mark) => mark.id)).toEqual(ids);
    expect(await list({ since: legacy.nextSeq })).toEqual({ items: [], nextSeq: 53 });
    expect((await call("get_mark_crop", { id: "m51" })).structured).toMatchObject({ mark: { id: "m51" } });
  });

  it("get_mark_crop returns a whole review in order, flags changed cards and survives a missing mark", async () => {
    const box = { x: 0, y: 0, w: 10, h: 10 };
    const call = harness({
      cards: [makeCard("hero", { rev: 6 }), makeCard("plan", { rev: 4 })],
      marks: [
        makeMark("m1", { seq: 1, text: "bigger", target: { cardId: cid("plan"), ...box }, cardRev: 4 }),
        makeMark("m2", { seq: 2, text: "cut this", target: { cardId: cid("hero"), ...box }, cardRev: 4 }),
        makeMark("m3", { seq: 3, text: "old mark", target: { cardId: cid("hero"), ...box } }),
      ],
    });
    const { blocks, image, structured } = await call("get_mark_crop", { ids: ["m2", "m9", "m1", "m2", "m3"] });
    expect(image).toBeUndefined();
    expect(blocks?.map((block) => (block.type === "text" ? block.text : block.mimeType))).toEqual([
      expect.stringMatching(/^- m2 .*"cut this".*\(drawn at v4, now v6\) The crop shows the current card/),
      "image/png",
      expect.stringContaining("m9: no crop. Mark m9 not found"),
      expect.stringMatching(/^- m1 .*"bigger" · Target: a region of the board \(see the crop\)\.$/),
      "image/png",
      expect.stringMatching(/^- m3 .*"old mark" · Target: a region of the board \(see the crop\)\.$/),
      "image/png",
    ]);
    expect(structured).toMatchObject({
      crops: [
        { id: "m2", mark: { cardRev: 4 }, currentCardRev: 6 },
        { id: "m9", error: expect.stringContaining("not found") },
        { id: "m1", mark: { cardRev: 4 }, currentCardRev: 4 },
        { id: "m3", currentCardRev: 6 },
      ],
    });
  });

  it("get_mark_crop reads mark pages only until every requested mark is found", async () => {
    const marks = Array.from({ length: 120 }, (_, i) => makeMark(`m${i + 1}`, { seq: i + 1 }));
    const call = harness({ marks });
    const listMarks = vi.spyOn(call.workspace.main, "listMarks");
    for (const [ids, pages] of [
      [["m1"], 1],
      [["m1", "m60"], 2],
      [["m1", "m999"], 3],
    ] as const) {
      listMarks.mockClear();
      const { structured } = await call("get_mark_crop", { ids });
      expect(listMarks).toHaveBeenCalledTimes(pages);
      expect(structured).toMatchObject({
        crops: ids.map((id) => (id === "m999" ? { id, error: expect.any(String) } : { id, mark: { id } })),
      });
    }
  });

  it("get_mark_crop still returns a crop whose mark is past the scan limit", async () => {
    const marks = Array.from({ length: 1001 }, (_, i) => makeMark(`m${i + 1}`, { seq: i + 1 }));
    const { blocks, structured } = await harness({ marks })("get_mark_crop", { ids: ["m1001"] });
    expect(blocks).toMatchObject([
      { type: "text", text: "- m1001: details are past the scan limit; use the submitted review." },
      { type: "image" },
    ]);
    expect(structured).toMatchObject({ crops: [{ id: "m1001", mark: null, currentCardRev: null }] });
  });

  it("get_mark_crop takes one of id or ids, caps a batch at 6 and fails when no crop renders", async () => {
    const seed = { marks: [makeMark("m1")] };
    const call = harness(seed);
    for (const args of [{}, { id: "m1", ids: ["m1"] }]) {
      await expect(call("get_mark_crop", args)).rejects.toThrow("Pass either id or ids");
    }
    for (const ids of [[], ["m1", "m2", "m3", "m4", "m5", "m6", "m7"]]) {
      await expect(call("get_mark_crop", { ids })).rejects.toThrow("Invalid arguments");
    }
    expect((await call("get_mark_crop", { ids: ["m1"] })).structured).toMatchObject({
      crops: [{ id: "m1", currentCardRev: null }],
    });
    await expect(harness(seed, "offline")("get_mark_crop", { ids: ["m1"] })).rejects.toThrow("Draugh is busy");
    await expect(call("get_mark_crop", { ids: ["m8", "m9"] })).rejects.toThrow(
      /^Mark m8 not found.*\nMark m9 not found/,
    );
  });

  it("get_mark_crop tells the agent to retry while the capture pool is offline", async () => {
    const card = makeCard("hero");
    const mark = makeMark("m1", { target: { cardId: card.id, x: 0, y: 0, w: 10, h: 10 } });
    const call = harness({ cards: [card], marks: [mark] }, "offline");
    await expect(call("get_mark_crop", { id: "m1" })).rejects.toThrow("Draugh is busy; retry in a few seconds.");
  });

  it("ack_mark tells agents that only humans resolve", async () => {
    const call = harness({ marks: [makeMark("m1")] });
    await expect(call("ack_mark", { id: "m1", status: "resolved" })).rejects.toThrow(
      "Only humans resolve marks; use status='addressed'.",
    );
    await expect(call("ack_mark", { id: "m1", status: "resolve" }, humanCaller)).rejects.toBeInstanceOf(ToolError);
  });
});

describe("adapters/mcp/tools agent notes and annotations", () => {
  const other: Caller = { ...agentCaller, instance: iid("claude@mac") };

  it("create_note pins an auto-placed cobalt note, on the floor, or to a card section", async () => {
    const call = harness({ cards: [makeCard("a")] });
    const pinned = await call("create_note", { text: "axis", pin: { kind: "card", id: "a" }, tone: "mist" });
    expect(pinned.structured).toMatchObject({
      authorKind: "agent",
      tone: "mist",
      target: { cardId: "a", ref: { kind: "card", id: "a" } },
      anchor: { x: 704, y: 204 },
    });
    expect("element" in (pinned.structured as { target: object }).target).toBe(false);
    const floor = await call("create_note", { text: "aside", at: { x: 3, y: 4 } });
    expect(floor.structured).toMatchObject({ target: { cardId: null, x: 3, y: 4 }, anchor: { x: 3, y: 4 } });
    expect("tone" in (floor.structured as object)).toBe(false);
    const section = await call("create_note", {
      text: "legend",
      pin: { kind: "card", id: "a" },
      section: { selector: "#legend", textSnippet: "Legend" },
      at: { x: 1, y: 2 },
    });
    expect(section.structured).toMatchObject({
      anchor: { x: 1, y: 2 },
      target: { element: { selector: "#legend", tag: "", textSnippet: "Legend", outerHtmlSnippet: "" } },
    });
    const bare = await call("create_note", { text: "h1", pin: { kind: "card", id: "a" }, section: { selector: "h1" } });
    expect(bare.structured).toMatchObject({ target: { element: { selector: "h1", textSnippet: "" } } });
    for (const args of [
      { text: "x", section: { selector: "h1" } },
      { text: "x", pin: { kind: "frame", id: "f1" }, section: { selector: "h1" } },
    ]) {
      await expect(call("create_note", args)).rejects.toThrow(
        "section needs pin {kind: 'card', id} naming the card that holds the element.",
      );
    }
    await expect(call("create_note", { text: "", at: { x: 0, y: 0 } })).rejects.toThrow(/Invalid arguments/);
    await expect(call("create_note", { text: "x", pin: { kind: "card", id: "zz" } })).rejects.toThrow(
      "not_found: card zz not found on the board.. Call read_annotations or list_marks to find valid ids.",
    );
  });

  it("update_note and resolve_note touch only the caller's own notes", async () => {
    const call = harness({
      marks: [makeMark("m1"), makeMark("m2", { authorKind: "agent", author: agentCaller.instance })],
    });
    const edited = await call("update_note", { id: "m2", text: "better", at: { x: 7, y: 8 }, tone: "sage" });
    expect(edited.structured).toMatchObject({ text: "better", anchor: { x: 7, y: 8 }, tone: "sage" });
    const kept = await call("update_note", { id: "m2", text: "again" });
    expect(kept.structured).toMatchObject({ text: "again", anchor: { x: 7, y: 8 } });
    await expect(call("update_note", { id: "m2", text: "x" }, other)).rejects.toThrow(
      "Agents edit and resolve only their own notes. Reply to a human mark with ack_mark instead.",
    );
    await expect(call("resolve_note", { id: "m1" })).rejects.toThrow(/^forbidden: Only humans may resolve mark m1/);
    await expect(call("update_note", { id: "m9", text: "x" })).rejects.toThrow("Mark m9 not found");
    await expect(call("resolve_note", { id: "m9" })).rejects.toThrow("Mark m9 not found");
    expect((await call("resolve_note", { id: "m2" })).structured).toMatchObject({ status: "resolved" });
  });

  it("list_marks filters by author kind", async () => {
    const call = harness({ marks: [makeMark("m1"), makeMark("m2", { seq: 2, authorKind: "agent" })] });
    const humans = await call("list_marks", { authorKind: "human" });
    expect((humans.structured as { items: ReadonlyArray<{ id: string }> }).items.map((m) => m.id)).toEqual(["m1"]);
  });

  it("add_callout and add_highlight lay out annotations from ids", async () => {
    const call = harness({ cards: [makeCard("a")] });
    const callout = await call("add_callout", { target: { kind: "card", id: "a" }, text: "hot", side: "left" });
    expect(callout.structured).toMatchObject({ annotation: { kind: "callout", side: "left" } });
    const box = await call("add_highlight", {
      id: "hl",
      targets: [{ kind: "card", id: "a" }],
      shape: "frame",
      title: "A",
    });
    expect(box.structured).toMatchObject({ annotation: { id: "hl", kind: "highlight", frameIds: ["hl"] } });
    await expect(call("add_highlight", { targets: [{ kind: "card", id: "zz" }] })).rejects.toThrow(
      "not_found: card zz not found on the board. Call read_annotations or board_snapshot to find valid ids.",
    );
    await expect(call("add_callout", { target: { kind: "card", id: "zz" }, text: "x" })).rejects.toThrow(
      "Call read_annotations or board_snapshot to find valid ids.",
    );
  });
});

describe("adapters/mcp/tools canvas control", () => {
  it("fork_card places a variant beside its source and explains id conflicts", async () => {
    const call = harness({ cards: [makeCard("hero")] });
    const out = await call("fork_card", { sourceId: "hero", id: "hero-b", idempotencyKey: "f1" });
    expect(out.structured).toMatchObject({ id: "hero-b", title: "hero variant", frame: { x: 760 } });
    await expect(call("fork_card", { sourceId: "hero", id: "hero-b", idempotencyKey: "f2" })).rejects.toThrow(
      /^conflict: .*Pick another id or omit id\./,
    );
    await expect(call("fork_card", { sourceId: "ghost", idempotencyKey: "f3" })).rejects.toThrow(/^not_found:/);
  });

  it("create_instances places a variant matrix and lists each instance's component", async () => {
    const controls = [{ key: "size", label: "Size", type: "select", options: ["sm", "lg"], default: "sm" }];
    const content = `<script type="application/json" id="draugh-props">${JSON.stringify({ controls })}</script>`;
    const call = harness({ cards: [makeCard("button", { kind: "html", content })] });
    const instances = [{ values: { size: "sm" } }, { values: { size: "lg" } }];
    const out = await call("create_instances", { sourceId: "button", instances, idempotencyKey: "i1" });
    expect(out.structured).toMatchObject({
      cards: [{ title: "sm · button" }, { title: "lg · button" }],
      userFeedback: [],
    });
    const snapshot = (await call("board_snapshot", {})).structured as { cards: ReadonlyArray<{ component?: string }> };
    expect(snapshot.cards.map(({ component }) => component)).toEqual([undefined, "button", "button"]);
    await expect(
      call("create_instances", { sourceId: "button", instances: [{ values: { size: "xl" } }], idempotencyKey: "i2" }),
    ).rejects.toThrow(/^bad_request: .*Read the source card for its control keys/s);
    await expect(call("create_instances", { sourceId: "button", instances: [], idempotencyKey: "i3" })).rejects.toThrow(
      /^Invalid arguments for create_instances: Expected a value with a length between 1 and 50/,
    );
  });

  it("connect_cards adds and removes an edge", async () => {
    const call = harness({ cards: [makeCard("a"), makeCard("b")] });
    expect((await call("connect_cards", { from: "a", to: "b" })).structured).toMatchObject({
      edges: [{ from: "a", to: "b" }],
    });
    expect((await call("connect_cards", { from: "a", to: "b", action: "disconnect" })).structured).toMatchObject({
      edges: [],
    });
    await expect(call("connect_cards", { from: "a", to: "b", action: "toggle" })).rejects.toThrow(
      "Invalid arguments for connect_cards",
    );
  });

  it("starts and stops flow on an overlay and a card link without losing the route", async () => {
    const call = harness({ cards: [makeCard("a"), makeCard("b")] });
    const link = { from: "a", to: "b", routing: "elbow" };
    const arrow = { id: "overlay", kind: "arrow", x: 0, y: 20, w: 120, h: 30 };
    await call("connect_cards", link);
    for (const style of ["flow", "smooth"]) {
      const edges = await call("connect_cards", { from: "a", to: "b", style });
      expect(edges.structured).toMatchObject({ edges: [{ ...link, style }] });
      const primitives = [{ ...arrow, strokeStyle: style }];
      expect((await call("canvas_draw", { primitives })).structured).toMatchObject({ primitives });
    }
  });

  it("connect_cards bends an edge and bend: null clears it", async () => {
    const call = harness({ cards: [makeCard("a"), makeCard("b")] });
    const bent = { from: "a", to: "b", style: "smooth", routing: "curved", bend: { dx: 0, dy: -90 }, color: "#2f3cff" };
    expect((await call("connect_cards", bent)).structured).toMatchObject({ edges: [bent] });
    const cleared = await call("connect_cards", { from: "a", to: "b", bend: null });
    expect(cleared.structured).toMatchObject({ edges: [{ from: "a", to: "b", style: "smooth", routing: "curved" }] });
    expect(JSON.stringify(cleared.structured)).not.toContain("bend");
  });

  it("reports only effective changes and flags a collapsed connector without dropping feedback", async () => {
    const call = harness({ marks: [makeMark("m1", { author: humanCaller.instance, seq: 1 })] });
    const a = { id: "left", kind: "rect", x1: 0, y1: 0, x2: 100, y2: 80 };
    const b = { ...a, id: "right", x1: 200, x2: 300 };
    const link = {
      id: "link",
      kind: "arrow",
      x1: 100,
      y1: 40,
      x2: 200,
      y2: 40,
      startBinding: { targetKind: "shape", targetId: "left", anchor: "e" },
      endBinding: { targetKind: "shape", targetId: "right", anchor: "w" },
    };
    const frame = { id: "group", name: "Group", x: -20, y: -20, w: 400, h: 200 };
    const send = (args: object) => call("mutate_canvas", { changesOnly: true, ...args });
    const created = await send({ upsertShapes: [a, b, link], upsertFrames: [frame] });
    expect(created.structured).toMatchObject({
      ink: [a, b, link],
      frames: [frame],
      seq: 2,
      userFeedback: [{ id: "m1" }],
    });
    expect(created.structured).not.toHaveProperty("warnings");
    const moved = await send({ patchShapes: [{ id: "right", dx: -100 }] });
    expect(moved.structured).toMatchObject({
      ink: [
        { id: "right", x1: 100 },
        { id: "link", x1: 100, x2: 100 },
      ],
      frames: [],
      seq: 3,
      userFeedback: [],
      warnings: ["Connector link may be hidden. Leave a gap between left and right."],
    });
    expect((await send({ patchShapes: [{ id: "right", dx: 0 }] })).structured).toEqual({
      ink: [],
      frames: [],
      deletedShapeIds: [],
      deletedFrameIds: [],
      seq: 4,
      userFeedback: [],
    });
    const read = (args: object) => call("read_annotations", args);
    expect((await read({ ids: ["left", "group"] })).structured).toMatchObject({
      shapes: [a],
      frames: [frame],
      moreShapes: 0,
    });
    expect((await read({ bounds: { x: 101, y: 20, w: 1, h: 1 } })).structured).toMatchObject({
      shapes: [{ id: "right" }],
      frames: [frame],
    });
    expect((await read({ limit: 1 })).structured).toMatchObject({ shapes: [a], moreShapes: 2 });
    expect((await read({ ids: ["right"], bounds: { x: 0, y: 10, w: 10, h: 10 } })).structured).toMatchObject({
      shapes: [],
      frames: [],
    });
    expect((await read({})).structured).not.toHaveProperty("moreShapes");
    await expect(read({ limit: 0 })).rejects.toThrow("Invalid arguments");
    await expect(read({ limit: 2001 })).rejects.toThrow("Invalid arguments");
    const deleted = await send({ deleteShapeIds: ["left", "missing"], deleteFrameIds: ["group"] });
    expect(deleted.structured).toMatchObject({
      deletedShapeIds: ["left"],
      deletedFrameIds: ["group"],
      ink: [{ id: "link" }],
    });
    expect(deleted.structured).not.toHaveProperty("warnings");
    expect((await call("mutate_canvas", { patchShapes: [{ id: "right", dx: 5 }] })).structured).toEqual({
      ink: [expect.objectContaining({ id: "right", x1: 105 }), expect.objectContaining({ id: "link", x2: 105 })],
      frames: [],
      seq: 6,
      userFeedback: [],
    });
  });

  it("read_annotations returns marks, shapes, and frames, optionally around one card", async () => {
    const reader: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
    const call = harness({
      cards: [makeCard("a")],
      marks: [makeMark("m1", { target: { cardId: cid("a"), x: 0, y: 0, w: 1, h: 1 } }), makeMark("m2")],
    });
    expect((await call("read_annotations", {}, reader)).structured).toMatchObject({
      marks: [{ id: "m1" }, { id: "m2" }],
      shapes: [],
      frames: [],
    });
    const around = await call("read_annotations", { cardId: "a", includeResolved: true }, reader);
    expect(around.structured).toMatchObject({ marks: [{ id: "m1" }] });
    await expect(call("read_annotations", { cardId: "A!" }, reader)).rejects.toThrow(
      "Invalid arguments for read_annotations",
    );
  });

  it("publishes the guide's SVG example as one card with an accessible count", async () => {
    const call = harness();
    const guide = await call("get_design_guide", {});
    const example = guide.text.split("### A complete visual card")[1]?.split("## Editable diagrams")[0];
    const args = JSON.parse(example?.split("```json\n")[1]?.split("\n```")[0] ?? "");
    expect((await call("write_card", args)).structured).toMatchObject({ id: "workshop", rev: 1 });
    expect((await call("read_card", { id: "workshop" })).structured).toMatchObject({
      kind: "html",
      title: "Three of eight seats are open",
      content: expect.stringContaining("aria-label='Five seats taken, three open'"),
    });
    expect((await call("focus_viewport", { cardId: "workshop" })).structured).toMatchObject({
      focused: true,
      cardId: "workshop",
    });
  });

  it("publishes the guide's Mermaid example as a single readable card and focuses it", async () => {
    const call = harness();
    const guide = await call("get_design_guide", {});
    const example = guide.text.split("### A Markdown flow")[1]?.split("### Mermaid layout tips")[0];
    const args = JSON.parse(example?.split("```json\n")[1]?.split("\n```")[0] ?? "");
    const result = await call("write_card", args);
    expect(result.structured).toMatchObject({ id: "job-retries", rev: 1 });
    expect(result.structured).not.toHaveProperty("diagnostics");
    expect((await call("read_card", { id: "job-retries" })).structured).toMatchObject({
      kind: "md",
      title: "Failed jobs get two retries",
      content: expect.stringContaining("```mermaid\nflowchart TD"),
    });
    expect((await call("focus_viewport", { cardId: "job-retries" })).structured).toMatchObject({
      focused: true,
      cardId: "job-retries",
    });
  });

  it("runs the guide's tldraw example and restyles it in place with Excalidraw", async () => {
    const call = harness();
    const guide = await call("get_design_guide", {});
    const styles = guide.text.split("### Choose a drawing style")[1]?.split("### Canvas reference")[0] ?? "";
    const [draw, animate, restyle, note, callout] = [...styles.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) =>
      JSON.parse(m[1] ?? ""),
    );
    const created = await call("mutate_canvas", draw);
    expect(created.structured).toMatchObject({
      frames: [{ id: "dispatch-frame", name: "The worker takes the next job" }],
      ink: [
        { kind: "oval", parentId: "dispatch-frame", label: "Queue", fontFamily: "tldraw", fillStyle: "none" },
        { kind: "hexagon", parentId: "dispatch-frame", label: "Worker", fontFamily: "tldraw", fillStyle: "solid" },
        {
          strokeStyle: "smooth",
          label: "Take job",
          arrowheadEnd: "arrow",
          startBinding: { targetId: "queue", anchor: "e" },
          endBinding: { targetId: "worker", anchor: "w" },
        },
      ],
    });
    expect((await call("mutate_canvas", animate)).structured).toMatchObject({
      ink: [
        {},
        {},
        {
          id: "dispatch",
          strokeStyle: "flow",
          label: "Take job",
          startBinding: { targetId: "queue", anchor: "e" },
          endBinding: { targetId: "worker", anchor: "w" },
        },
      ],
    });
    const revised = await call("mutate_canvas", restyle);
    expect(revised.structured).toMatchObject({
      ink: [
        { id: "queue", label: "Queue", fontFamily: "excalidraw" },
        { id: "worker", label: "Worker", fontFamily: "excalidraw" },
        { strokeStyle: "sketchy", x1: 250, x2: 350 },
      ],
    });
    const withNote = await call("mutate_canvas", note);
    expect(withNote.structured).toMatchObject({
      ink: [{}, {}, {}, { id: "retry", kind: "note", label: "Retry failed jobs" }],
    });
    expect((await call("add_callout", callout)).structured).toMatchObject({
      annotation: { id: "order", shapeIds: ["order-label", "order-arrow"] },
    });
    const moved = await call("mutate_canvas", { patchShapes: [{ id: "queue", dx: 20 }] });
    expect(moved.structured).toMatchObject({
      ink: expect.arrayContaining([
        expect.objectContaining({ id: "dispatch", x1: 270, x2: 350 }),
        expect.objectContaining({ id: "order-arrow", x2: 170, y2: 156 }),
      ]),
    });
  });

  it("round-trips styled connectors, rich labels, grouped shapes and highlights over MCP", async () => {
    const call = harness();
    const style = {
      strokeStyle: "dotted",
      arrowheadStart: "dot",
      arrowheadEnd: "triangle",
      waypoints: [{ x: 50, y: 20 }],
      spline: "cubic",
    };
    const text = {
      fontFamily: "serif",
      align: "end",
      verticalAlign: "start",
      labelColor: "#232323",
      richText: [{ text: "ok", bold: true, italic: true }],
    };
    const box = {
      id: "a",
      kind: "cloud",
      x1: 0,
      x2: 120,
      y1: 0,
      y2: 70,
      label: "ok",
      ...text,
      fillStyle: "pattern",
      groupId: "g",
      parentId: "f",
    };
    const line = { id: "b", kind: "arrow", x1: 0, x2: 100, y1: 0, y2: 90, ...style };
    const pen = {
      id: "c",
      kind: "stroke",
      size: 12,
      points: [
        [1, 3, 0.5],
        [6, 4, 0.5],
      ],
      highlighter: true,
    };
    const frame = { id: "f", name: "Page", x: 0, y: 0, w: 300, h: 220, clip: true };
    const out = await call("mutate_canvas", { upsertFrames: [frame], upsertShapes: [box, line, pen] });
    expect(out.structured).toMatchObject({ frames: [frame], ink: [box, line, pen] });
    const overlay = { ...style, ...text, kind: "arrow", x: 0, y: 0, w: 110, h: 20, text: "ok" };
    expect((await call("canvas_draw", { primitives: [overlay] })).structured).toMatchObject({ primitives: [overlay] });
    await expect(call("mutate_canvas", { patchShapes: [{ id: "b", arrowheadEnd: "bogus" }] })).rejects.toThrow(
      "Invalid arguments",
    );
  });

  it("accepts all tldraw-style kinds on both canvas tools and keeps labels with a moved shape", async () => {
    const call = harness();
    const shapes = GEO_KINDS.map((kind) => ({ kind, id: kind, x1: 10, y1: 20, x2: 110, y2: 120, label: kind }));
    expect((await call("mutate_canvas", { upsertShapes: shapes })).structured).toMatchObject({ ink: shapes });
    const shifted = await call("mutate_canvas", { patchShapes: [{ id: "triangle", dx: 30, label: "Alert" }] });
    expect(shifted.structured).toMatchObject({
      ink: [{ ...shapes[0], x1: 40, x2: 140, label: "Alert" }, ...shapes.slice(1)],
    });
    const primitives = GEO_KINDS.map((kind) => ({ kind, id: kind, x: 10, y: 20, w: 100, h: 100, text: kind }));
    expect((await call("canvas_draw", { primitives })).structured).toMatchObject({ primitives });
    await expect(call("mutate_canvas", { upsertShapes: [{ ...shapes[0], kind: "unknown-shape" }] })).rejects.toThrow(
      "Invalid arguments",
    );
    await expect(call("mutate_canvas", { patchShapes: [{ id: "note", label: "a".repeat(501) }] })).rejects.toThrow(
      "Invalid arguments",
    );
  });

  it("creates and restyles dashed strokes without changing the fill, routing or label", async () => {
    const call = harness();
    const box = { id: "cloud", kind: "cloud", x1: 0, y1: 0, x2: 150, y2: 80, fillStyle: "solid", label: "Retry" };
    const arrow = { id: "next", kind: "arrow", x1: 150, y1: 40, x2: 280, y2: 40, routing: "elbow" };
    const created = await call("mutate_canvas", { upsertShapes: [{ ...box, strokeStyle: "dashed" }, arrow] });
    expect(created.structured).toMatchObject({ ink: [{ ...box, strokeStyle: "dashed" }, arrow] });
    const changed = await call("mutate_canvas", {
      patchShapes: [
        { id: "cloud", strokeStyle: "smooth" },
        { id: "next", strokeStyle: "dashed" },
      ],
    });
    expect(changed.structured).toMatchObject({
      ink: [
        { ...box, strokeStyle: "smooth" },
        { ...arrow, strokeStyle: "dashed" },
      ],
    });
    const overlay = { kind: "rect", x: 10, y: 20, w: 110, h: 60, strokeStyle: "dashed" };
    expect((await call("canvas_draw", { primitives: [overlay] })).structured).toMatchObject({ primitives: [overlay] });
    await expect(call("canvas_draw", { primitives: [{ ...overlay, strokeStyle: "unknown" }] })).rejects.toThrow(
      "Invalid arguments",
    );
  });

  it("keeps a connector bound to the slanted side of a moving triangle", async () => {
    const call = harness();
    const target = { targetKind: "shape", targetId: "warning", anchor: "e" };
    await call("mutate_canvas", {
      upsertShapes: [
        { id: "warning", kind: "triangle", x1: 10, y1: 20, x2: 110, y2: 120, label: "Alert" },
        { id: "send", kind: "arrow", x1: 0, y1: 0, x2: 300, y2: 70, startBinding: target },
      ],
    });
    const updated = await call("mutate_canvas", { patchShapes: [{ id: "warning", dx: 20 }] });
    expect(updated.structured).toMatchObject({
      ink: [
        { id: "warning", x1: 30, x2: 130, label: "Alert" },
        { id: "send", startBinding: target, x1: 105, y1: 70 },
      ],
    });
  });

  it("mutate_canvas draws bound cobalt arrows and explains unknown ids", async () => {
    const call = harness({ cards: [makeCard("a")] });
    const out = await call("mutate_canvas", {
      upsertShapes: [
        { id: "box", kind: "rect", x1: 800, y1: 0, x2: 900, y2: 100 },
        {
          kind: "arrow",
          x1: 0,
          y1: 0,
          x2: 0,
          y2: 0,
          routing: "elbow",
          color: "#f43f5e",
          startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
          endBinding: { targetKind: "shape", targetId: "box", anchor: "w" },
        },
      ],
      upsertFrames: [{ name: "Flow", x: 0, y: 0, w: 1000, h: 600 }],
    });
    expect(out.structured).toMatchObject({
      ink: [{ id: "box" }, { id: "sh-2", x1: 640, y1: 240, x2: 800, y2: 50, color: "#2f3cff" }],
      frames: [{ id: "fr-1", name: "Flow" }],
    });
    await expect(call("mutate_canvas", { patchShapes: [{ id: "ghost", dx: 1 }] })).rejects.toThrow(
      /^not_found: shape ghost not found\. Call read_annotations/,
    );
    await expect(call("mutate_canvas", { upsertShapes: [{ kind: "blob" }] })).rejects.toThrow(
      "Invalid arguments for mutate_canvas",
    );
  });

  it("canvas_draw adds cobalt primitives and clears them", async () => {
    const call = harness();
    const out = await call("canvas_draw", {
      primitives: [
        { kind: "frame", x: 0, y: 0, w: 400, h: 300, text: "Flow" },
        { kind: "arrow", x: 10, y: 10, w: 100, h: 0, routing: "elbow" },
      ],
    });
    expect(out.structured).toMatchObject({ primitives: [{ id: "p1", color: "#2f3cff" }, { id: "p2" }] });
    expect((await call("canvas_draw", { action: "clear" })).structured).toMatchObject({ primitives: [] });
    await expect(
      call("canvas_draw", { primitives: [{ kind: "unknown-shape", x: 0, y: 0, w: 1, h: 1 }] }),
    ).rejects.toThrow("Invalid arguments for canvas_draw");
    const rect = { kind: "rect", x: 0, y: 0, w: 1, h: 1 };
    expect(
      (await call("canvas_draw", { primitives: Array.from({ length: 200 }, () => rect) })).structured,
    ).toMatchObject({
      seq: expect.any(Number),
    });
    await expect(call("canvas_draw", { primitives: Array.from({ length: 201 }, () => rect) })).rejects.toThrow(
      "Invalid arguments for canvas_draw",
    );
  });

  it("focus_viewport needs only read and a target", async () => {
    const reader: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
    const call = harness({ cards: [makeCard("a")] });
    expect((await call("focus_viewport", { cardId: "a" }, reader)).structured).toEqual({
      focused: true,
      cardId: "a",
      bounds: null,
    });
    await expect(call("focus_viewport", {}, reader)).rejects.toThrow(/^bad_request: pass cardId or bounds/);
  });

  it("explain_with_pen takes 1 to 6 short steps", async () => {
    const call = harness({ cards: [makeCard("a")] });
    const step = { cardId: "a", text: "t".repeat(90), selector: "#pay" };
    expect(
      (await call("explain_with_pen", { steps: Array.from({ length: 6 }, () => step) }, writer)).structured,
    ).toEqual({
      sent: 6,
    });
    for (const steps of [
      [],
      Array.from({ length: 7 }, () => step),
      [{ ...step, text: "" }],
      [{ ...step, text: "t".repeat(91) }],
    ]) {
      await expect(call("explain_with_pen", { steps }, writer)).rejects.toThrow(
        "Invalid arguments for explain_with_pen",
      );
    }
  });
});

describe("adapters/mcp/tools workspace", () => {
  it("routes board tools by boardId, defaulting to main, and 404s unknown boards", async () => {
    const call = harness({ cards: [makeCard("home")] });
    await call("create_board", { projectId: "default", name: "Retry flow" }, writer);
    const write = { id: "plan", kind: "md", content: "# plan", baseVersion: null, idempotencyKey: "k1" };
    expect((await call("write_card", { ...write, boardId: "retry-flow" }, writer)).structured).toMatchObject({
      id: "plan",
      rev: 1,
    });
    const onBoard = await call("board_snapshot", { boardId: "retry-flow" });
    expect(onBoard.structured).toHaveProperty("boardId", "retry-flow");
    expect((onBoard.structured as { cards: ReadonlyArray<{ id: string }> }).cards.map((c) => c.id)).toEqual(["plan"]);
    const onMain = await call("board_snapshot", {});
    expect(onMain.structured).not.toHaveProperty("boardId");
    expect((onMain.structured as { cards: ReadonlyArray<{ id: string }> }).cards.map((c) => c.id)).toEqual(["home"]);
    await expect(call("read_card", { id: "plan", boardId: "nope" })).rejects.toThrow(
      "not_found: Board nope not found. Call list_projects for valid ids.",
    );
    await expect(call("get_design_guide", { boardId: "main" })).rejects.toThrow(
      "Invalid arguments for get_design_guide",
    );
  });

  it("lists, creates, and settles projects and boards", async () => {
    const call = harness();
    const project = await call("create_project", { name: "Auth" }, writer);
    expect(project.structured).toMatchObject({ id: "auth", name: "Auth" });
    expect((await call("create_project", { name: "X", id: "custom" }, writer)).structured).toMatchObject({
      id: "custom",
    });
    await expect(call("create_project", { name: "X", id: "custom" }, writer)).rejects.toThrow(
      "conflict: Project custom already exists. A project with that id exists. Call list_projects, then pick another id or omit id.",
    );
    const board = await call("create_board", { projectId: "auth", name: "Retry flow", id: "rf" }, writer);
    expect(board.structured).toMatchObject({ id: "rf", projectId: "auth", settled: false, cardCount: 0 });
    await expect(call("create_board", { projectId: "auth", name: "Again", id: "rf" }, writer)).rejects.toThrow(
      "conflict: Board rf already exists. A board with that id exists. Call list_projects, then pick another id or omit id.",
    );
    expect((await call("rename_board", { boardId: "rf", name: "Retries" }, writer)).structured).toMatchObject({
      id: "rf",
      name: "Retries",
      settled: false,
    });
    expect((await call("settle_board", { boardId: "rf" }, writer)).structured).toMatchObject({ settled: true });
    expect((await call("settle_board", { boardId: "rf", settled: false }, writer)).structured).toMatchObject({
      settled: false,
      settledAt: null,
    });
    expect((await call("settle_board", { boardId: "rf", settled: true }, writer)).structured).toMatchObject({
      settled: true,
    });
    const listed = await call("list_projects", {});
    expect(listed.structured).toMatchObject({
      projects: [{ id: "default" }, { id: "auth" }, { id: "custom" }],
      boards: [{ id: "main" }, { id: "rf", settled: true }],
    });
    expect(JSON.parse(listed.text)).toEqual(listed.structured);
    await expect(call("settle_board", { boardId: "nope" }, writer)).rejects.toThrow(/^not_found: Board nope/);
    await expect(call("settle_board", {}, writer)).rejects.toThrow("Invalid arguments for settle_board");
  });
});

describe("adapters/mcp/tools assets and feedback waits", () => {
  it("upload_asset stores base64 bytes at a content-addressed url and dedupes re-uploads", async () => {
    const call = harness();
    const args = { dataBase64: Buffer.from("png!").toString("base64"), filename: "shot.png" };
    const out = await call("upload_asset", args);
    expect(out.structured).toMatchObject({
      url: expect.stringMatching(/^\/a\/[0-9a-f]{32}\.png$/),
      contentType: "image/png",
      bytes: 4,
    });
    expect((await call("upload_asset", { ...args, contentType: "image/png" })).structured).toEqual(out.structured);
    expect(TOOLS.find((t) => t.name === "upload_asset")?.annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: true,
    });
  });

  it("upload_asset explains malformed base64, unsupported types, oversized files, and missing scopes", async () => {
    const call = harness();
    await expect(call("upload_asset", { dataBase64: "@@", contentType: "image/png" })).rejects.toThrow(
      "dataBase64 is not valid base64. Encode the file's bytes as standard base64 with padding.",
    );
    await expect(call("upload_asset", { dataBase64: "aGk=", contentType: "text/html" })).rejects.toThrow(
      /^bad_request: upload a PNG.*Fix the arguments named in issues\[\]/,
    );
    await expect(
      call("upload_asset", {
        dataBase64: Buffer.alloc(16 * 1024 * 1024 + 1).toString("base64"),
        contentType: "image/png",
      }),
    ).rejects.toThrow(/^payload_too_large: asset exceeds 16777216 bytes\. Assets are capped at 16 MiB here/);
    const reader: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
    await expect(call("upload_asset", { dataBase64: "aGk=", contentType: "text/plain" }, reader)).rejects.toThrow(
      "upload_asset needs the 'write' scope",
    );
  });

  it("wait_for_feedback returns undelivered marks once, waits 30s by default, and times out empty", async () => {
    const bus = makeFakeEventBus();
    const subscriptions = { count: 0 };
    const layer = Layer.mergeAll(
      makeFakeBoardStore({ marks: [makeMark("m1", { seq: 3 })] }).layer,
      makeFakeCapture().layer,
      Layer.succeed(EventBus, {
        ...bus.shape,
        subscribe: (since, exclude) => {
          subscriptions.count += 1;
          return bus.shape.subscribe(since, exclude);
        },
      }),
      makeFakeAuthStore().layer,
      makeFakeWorkspaceStore().layer,
    );
    const { workspace } = runWorkspace(layer);
    const tool = TOOLS.find((t) => t.name === "wait_for_feedback");
    if (tool === undefined) throw new Error("no wait_for_feedback");
    const wait = (args: unknown) => tool.call(args, workspace, agentCaller);
    expect((await wait({ timeoutSec: 60 })).structured).toMatchObject({ items: [{ id: "m1" }], nextSeq: 3 });
    expect((await wait({ timeoutSec: 0.05 })).structured).toEqual({ items: [], nextSeq: 3 });
    const waiting = wait({});
    await expect.poll(() => subscriptions.count).toBe(2);
    const created = await workspace.main.createMark(
      { text: "n", target: { cardId: null, x: 0, y: 0, w: 1, h: 1 }, anchor: { x: 0, y: 0 }, strokes: [], shapes: [] },
      humanCaller,
    );
    expect((await waiting).structured).toMatchObject({ items: [{ id: created.id }] });
    await expect(wait({ timeoutSec: 61 })).rejects.toThrow(/Invalid arguments for wait_for_feedback/);
    await expect(wait({ timeoutSec: -1 })).rejects.toThrow(/Invalid arguments for wait_for_feedback/);
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: false });
  });
});

describe("adapters/mcp/tools HTTP parity", () => {
  const reader: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
  const hooker: Caller = { kind: "agent", instance: iid("hook@vps-1"), scopes: new Set(["read", "webhooks"]) };

  it("delete_card, restore_board, and set_palette are human-only", async () => {
    const call = harness({ cards: [makeCard("a")] });
    await expect(call("delete_card", { id: "a" })).rejects.toThrow(
      "forbidden: Only humans may delete cards.. Agent tokens cannot do this; ask the human to do it in the Draugh UI.",
    );
    await expect(call("set_palette", { palette: "night" })).rejects.toThrow(
      /^forbidden: Only humans may change.*ask the human/,
    );
    await expect(call("restore_board", { targetSha: "abcdef1" })).rejects.toThrow(
      /^forbidden: Only humans may restore/,
    );
    await expect(call("set_palette", { palette: "sand" }, humanCaller)).rejects.toThrow(
      "Invalid arguments for set_palette",
    );
    expect((await call("set_palette", { palette: "night" }, humanCaller)).structured).toEqual({
      palette: "night",
      seq: expect.any(Number),
    });
  });

  it("delete_card removes a card on the routed board and 404s unknown ids", async () => {
    const call = harness({ cards: [makeCard("a"), makeCard("b")] });
    expect((await call("delete_card", { id: "a" }, humanCaller)).structured).toEqual({
      deleted: true,
      seq: expect.any(Number),
    });
    const left = await call("board_snapshot", {});
    expect((left.structured as { cards: ReadonlyArray<{ id: string }> }).cards.map((c) => c.id)).toEqual(["b"]);
    await expect(call("delete_card", { id: "a" }, humanCaller)).rejects.toThrow(/^not_found: card a not found/);
    await expect(call("delete_card", { id: "b", boardId: "nope" }, humanCaller)).rejects.toThrow(
      /^not_found: Board nope/,
    );
  });

  it("board_history lists snapshots and restore_board brings one back", async () => {
    const call = harness({ cards: [makeCard("a"), makeCard("b", { seq: 2 })] });
    const history = await call("board_history", {}, reader);
    const { snapshots } = history.structured as { snapshots: ReadonlyArray<{ sha: string }> };
    expect(snapshots).toHaveLength(2);
    expect(JSON.parse(history.text)).toEqual(history.structured);
    expect((await call("board_history", { limit: 1 }, reader)).structured).toEqual({ snapshots: [snapshots[0]] });
    await expect(call("board_history", { limit: 101 }, reader)).rejects.toThrow("Invalid arguments for board_history");
    const sha = snapshots[1]?.sha ?? "";
    expect((await call("restore_board", { targetSha: sha }, humanCaller)).structured).toMatchObject({
      restoredFrom: sha,
    });
    await expect(call("restore_board", { targetSha: "abcdef1" }, humanCaller)).rejects.toThrow(
      /^not_found: .*Call board_history to pick a valid targetSha\./,
    );
  });

  it("board_feed lists the newest cards across boards", async () => {
    const call = harness({ cards: [makeCard("old", { updatedAt: "2026-01-01T00:00:00.000Z" })] });
    await call("create_board", { projectId: "default", name: "Other", id: "other" }, writer);
    const write = {
      id: "new",
      kind: "md",
      content: "# new",
      baseVersion: null,
      idempotencyKey: "k1",
      boardId: "other",
    };
    await call("write_card", write, writer);
    const feed = await call("board_feed", {}, reader);
    expect(feed.structured).toMatchObject({
      items: [
        { boardId: "other", cardId: "new" },
        { boardId: "main", cardId: "old" },
      ],
    });
    expect((await call("board_feed", { limit: 1 }, reader)).structured).toMatchObject({ items: [{ cardId: "new" }] });
    await expect(call("board_feed", { boardId: "main" }, reader)).rejects.toThrow("Invalid arguments for board_feed");
  });

  it("sync_trace appends or replaces a source's steps and read_trace reads them back", async () => {
    const call = harness();
    const step = (title: string) => ({ kind: "tool", title });
    expect((await call("sync_trace", { steps: [step("a"), step("b")], source: "s1" })).structured).toEqual({
      added: 2,
      count: 2,
    });
    expect((await call("sync_trace", { steps: [step("c")], source: "s1" })).structured).toEqual({
      added: 1,
      count: 1,
    });
    await call("sync_trace", { steps: [step("d")] });
    const all = await call("read_trace", {}, reader);
    expect(all.structured).toMatchObject({ steps: [{ title: "c", source: "s1" }, { title: "d" }], count: 2 });
    expect((await call("read_trace", { limit: 1 }, reader)).structured).toMatchObject({
      steps: [{ title: "d" }],
      count: 2,
    });
    await expect(call("sync_trace", { steps: [step("e")] }, reader)).rejects.toThrow(
      "sync_trace needs the 'write-or-edit' scope",
    );
  });

  it("register_webhook enforces the event bus's SSRF rules and per-board cap", async () => {
    const call = harness({}, "ready", EventBusLayer({}));
    const reg = (url: string) => ({ url, events: ["review.submitted"] });
    await expect(call("register_webhook", reg("http://100.64.0.9/hook"))).rejects.toThrow(
      "register_webhook needs the 'webhooks' scope",
    );
    for (const url of ["https://example.com/hook", "http://127.0.0.1:4242/auth/approve", "http://10.0.0.1/hook"]) {
      await expect(call("register_webhook", reg(url), hooker)).rejects.toThrow(
        /^bad_request: webhook destinations must be tailnet or DESK_WEBHOOK_ALLOWED_HOSTS hosts\./,
      );
    }
    const first = await call("register_webhook", { ...reg("http://100.64.0.9/hook"), bearerToken: "tok" }, hooker);
    expect(first.structured).toMatchObject({
      url: "http://100.64.0.9/hook",
      events: ["review.submitted"],
      format: "draugh",
      instance: "hook@vps-1",
      secret: expect.stringMatching(/^whsec_/),
    });
    expect(first.text).not.toContain("tok");
    for (let i = 1; i < 32; i += 1) await call("register_webhook", reg(`http://100.64.0.9/${i}`), hooker);
    await expect(call("register_webhook", reg("http://100.64.0.9/full"), hooker)).rejects.toThrow(
      /^bad_request: maximum of 32 webhooks per board reached\./,
    );
  });

  it("delete_webhook removes only the caller's own webhook", async () => {
    const call = harness({}, "ready", EventBusLayer({}));
    const hook = await call("register_webhook", { url: "http://100.64.0.9/hook", events: ["mark.created"] }, hooker);
    const { id } = hook.structured as { id: string };
    const other: Caller = { ...hooker, instance: iid("other@vps-1") };
    const missing = `Webhook ${id} not found. Pass an id that register_webhook returned to you.`;
    await expect(call("delete_webhook", { id }, other)).rejects.toThrow(missing);
    expect((await call("delete_webhook", { id }, hooker)).structured).toEqual({ deleted: true });
    await expect(call("delete_webhook", { id }, hooker)).rejects.toThrow(missing);
    await expect(call("delete_webhook", { id }, writer)).rejects.toThrow("delete_webhook needs the 'webhooks' scope");
  });
});

describe("adapters/mcp/reservation-tools reserve_card", () => {
  const target = { kind: "card", id: "a" };
  const rival: Caller = { ...writer, instance: iid("claude@mac") };

  it("shows a reservation to other agents in board_snapshot and read_card only while it lasts", async () => {
    const call = harness({ cards: [makeCard("a"), makeCard("b")] });
    const bare = (await call("board_snapshot", {})).structured;
    expect(bare).not.toHaveProperty("reservations");
    expect((await call("read_card", { id: "a" })).structured).not.toHaveProperty("reservation");
    const claimed = await call("reserve_card", { action: "claim", target, note: "copy" }, writer);
    expect(claimed.structured).toMatchObject({ held: true, reservation: { instance: "codex@vps-1", note: "copy" } });
    const { reservation } = claimed.structured as { reservation: object };
    expect((await call("board_snapshot", {}, rival)).structured).toEqual({ ...bare, reservations: [reservation] });
    expect((await call("read_card", { id: "a" }, rival)).structured).toMatchObject({ id: "a", reservation });
    expect((await call("read_card", { id: "b" }, rival)).structured).not.toHaveProperty("reservation");
    await call("reserve_card", { action: "release", target }, writer);
    expect((await call("board_snapshot", {}, rival)).structured).toEqual(bare);
  });

  it("does not show a frame's reservation on the card with the same id", async () => {
    const canvasFrames = [{ id: "a", name: "Flow", x: 0, y: 0, w: 10, h: 10 }];
    const call = harness({ cards: [makeCard("a")], canvasFrames });
    await call("reserve_card", { action: "claim", target: { kind: "frame", id: "a" } }, writer);
    expect((await call("read_card", { id: "a" }, rival)).structured).not.toHaveProperty("reservation");
  });

  it("keeps a reservation on its own board and names that board in the snapshot", async () => {
    const call = harness({ cards: [makeCard("a")] });
    await call.workspace.createBoard({ projectId: pid("default"), name: "Side" }, humanCaller);
    await call("write_card", {
      boardId: "side",
      id: "a",
      kind: "md",
      content: "x",
      baseVersion: null,
      idempotencyKey: "k",
    });
    await call("reserve_card", { boardId: "side", action: "claim", target }, writer);
    expect((await call("board_snapshot", {}, rival)).structured).not.toHaveProperty("reservations");
    expect((await call("board_snapshot", { boardId: "side" }, rival)).structured).toMatchObject({
      boardId: "side",
      reservations: [{ instance: "codex@vps-1" }],
    });
  });

  it("tells an agent what to do when it lost, can't release or can't find a card", async () => {
    const call = harness({ cards: [makeCard("a")] });
    const attempt = (action: string, caller: Caller, id = "a") =>
      call("reserve_card", { action, target: { ...target, id } }, caller);
    await expect(attempt("renew", writer)).rejects.toThrow("Stop, call read_card, and claim it again only if");
    await attempt("claim", writer);
    await expect(attempt("release", rival)).rejects.toThrow("Claim it to wait for it, or ask the human.");
    await expect(attempt("claim", writer, "gone")).rejects.toThrow("Call board_snapshot for valid card and frame ids.");
    await expect(attempt("claim", { ...writer, scopes: new Set(["read", "write"]) })).rejects.toThrow("'edit' scope");
  });
});

describe("adapters/mcp/review-tools connect_thread", () => {
  const webhookUrl = "https://relay.t3.codes/v1/hooks/906e9ed6/scheduled-task%3Aabc-1/tok_en";

  it("connects and disconnects a thread for a caller who can write, and drops it with the agent", async () => {
    const call = harness();
    const connect = async (disconnect?: boolean) =>
      (await call("connect_thread", { webhookUrl, ...(disconnect === undefined ? {} : { disconnect }) }, writer))
        .structured;
    expect(await connect()).toEqual({ boardId: "main", connected: true });
    expect(call.threads).toEqual([["main", webhookUrl, "codex@vps-1"]]);
    expect(await connect(true)).toEqual({ boardId: "main", connected: false });
    expect(call.threads).toEqual([]);
    await connect(false);
    await call.workspace.dropWebhooks(iid("claude@mac"));
    expect(call.threads).toHaveLength(1);
    await call.workspace.dropWebhooks(writer.instance);
    expect(call.threads).toEqual([]);
  });

  it("does not connect once the agent's call has been cut off", async () => {
    const { workspace, threads } = harness();
    const tool = TOOLS.find(({ name }) => name === "connect_thread");
    const cut = tool?.call({ webhookUrl }, workspace, writer, { signal: AbortSignal.abort() });
    await expect(cut).rejects.toThrow("aborted");
    expect(threads).toEqual([]);
  });

  it("does not let a read-only agent take over or disconnect a board's thread", async () => {
    const call = harness();
    const { workspace, threads } = call;
    const reader: Caller = { ...writer, instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
    await call("connect_thread", { webhookUrl }, writer);
    await expect(call("connect_thread", { webhookUrl: `${webhookUrl}2` }, reader)).rejects.toThrow("'write' scope");
    await expect(workspace.connectThread(DEFAULT_BOARD_ID, `${webhookUrl}2`, reader)).rejects.toThrow("write");
    await expect(workspace.disconnectThread(DEFAULT_BOARD_ID, webhookUrl, reader)).rejects.toThrow("write");
    expect(threads).toEqual([["main", webhookUrl, writer.instance]]);
  });

  it.each([
    "http://relay.t3.codes/v1/hooks/a/b/c",
    "https://relay.t3.codes.evil.example/v1/hooks/a/b/c",
    "https://relay-t3.codes/v1/hooks/a/b/c",
    "https://relay.t3-codes/v1/hooks/a/b/c",
    "https://relay.t3.codes/v1/other/a/b/c",
    "https://relay.t3.codes/v1/hooks/a/b",
    "https://relay.t3.codes/v1/hooks/a/b/c/d",
    "https://relay.t3.codes/v1/hooks/a/../c",
    "https://relay.t3.codes/v1/hooks/a/b/c?next=1",
    "see https://relay.t3.codes/v1/hooks/a/b/c",
  ])("refuses %s", async (url) => {
    const call = harness();
    await expect(call("connect_thread", { webhookUrl: url })).rejects.toThrow("Invalid arguments");
    expect(call.threads).toEqual([]);
  });
});
