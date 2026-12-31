import { once } from "node:events";
import { PassThrough } from "node:stream";
import { Layer, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  bid,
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
} from "../../../test/fakes.ts";
import { BaseVersion } from "../../domain/board-ids.ts";
import { MAX_STDIO_LINE_BYTES } from "../../domain/limits.ts";
import { MCP_PROTOCOL_VERSION } from "./initialize.ts";
import { TOOL_LIST, handleMcpLineJson, localMcpHandler, runStdioMcp } from "./server.ts";
import { serveLines } from "./line-reader.ts";
import { withMcpBoard } from "./board-calls.ts";
import type { JsonRpcResponse } from "./json-rpc.ts";
import { SERVER_INSTRUCTIONS } from "./tools.ts";

const card = makeCard("hero");
const { workspace } = runWorkspace(
  Layer.mergeAll(
    makeFakeBoardStore({
      cards: [card],
      marks: [makeMark("m1", { target: { cardId: card.id, x: 0, y: 0, w: 1, h: 1 } })],
    }).layer,
    makeFakeCapture().layer,
    makeFakeEventBus().layer,
    makeFakeAuthStore().layer,
    makeFakeWorkspaceStore().layer,
  ),
);

const send = async (message: unknown): Promise<JsonRpcResponse | null> =>
  JSON.parse((await handleMcpLineJson(JSON.stringify(message), workspace, agentCaller)) ?? "null");

const rpc = (method: string, params?: unknown) => send({ jsonrpc: "2.0", id: 1, method, params });

const notify = (method: string) => send({ jsonrpc: "2.0", method });

describe("adapters/mcp/server JSON-RPC messages", () => {
  it("initializes with the negotiated protocol version and server instructions", async () => {
    const res = await rpc("initialize", { protocolVersion: "2025-03-26" });
    expect(res?.result).toEqual({
      protocolVersion: "2025-03-26",
      capabilities: {
        tools: { listChanged: false },
        extensions: { "io.modelcontextprotocol/events": {} },
        experimental: { "io.modelcontextprotocol/events": {} },
      },
      serverInfo: { name: "desk", title: "Draugh", version: "1.0.0" },
      instructions: SERVER_INSTRUCTIONS,
    });
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" }))?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
    });
    expect(MCP_PROTOCOL_VERSION).toBe("2025-06-18");
    expect(SERVER_INSTRUCTIONS).toContain("Omit boardId for the session board.");
  });

  it("answers ping and stays silent for notifications", async () => {
    expect(await rpc("ping")).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  it("locks the tools/list contract", async () => {
    const res = await rpc("tools/list");
    expect(res?.result).toEqual({ tools: TOOL_LIST });
    await expect(`${JSON.stringify(TOOL_LIST, null, 2)}\n`).toMatchFileSnapshot("./__snapshots__/tools-list.snap");
  });

  it("returns text plus structuredContent from tools/call", async () => {
    const res = await rpc("tools/call", { name: "read_card", arguments: { id: "hero" } });
    expect(res?.result).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining('"id":"hero"') }],
      structuredContent: { id: "hero", kind: "html" },
    });
  });

  it("moves a Markdown block through tools/call and returns the new order", async () => {
    const id = "outline";
    const content = "A\n\nB\n\nC";
    const invoke = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args }))?.result;
    const receipt = Schema.decodeUnknownSync(
      Schema.Struct({ structuredContent: Schema.Struct({ baseVersion: BaseVersion, rev: Schema.Int }) }),
    );
    const created = receipt(
      await invoke("write_card", { id, kind: "md", content, baseVersion: null, idempotencyKey: "outline" }),
    );
    const moved = receipt(
      await invoke("edit_markdown_block", {
        id,
        baseVersion: created.structuredContent.baseVersion,
        idempotencyKey: "move",
        edit: { op: "move", index: 0, to: 2 },
      }),
    );
    expect(moved.structuredContent.rev).toBe(2);
    expect(await invoke("read_markdown_blocks", { id })).toMatchObject({
      structuredContent: {
        rev: 2,
        baseVersion: moved.structuredContent.baseVersion,
        blocks: [
          { index: 0, text: "B" },
          { index: 1, text: "C" },
          { index: 2, text: "A" },
        ],
      },
    });
  });

  it("puts the crop image block before the metadata text for get_mark_crop", async () => {
    const res = await rpc("tools/call", { name: "get_mark_crop", arguments: { id: "m1" } });
    expect(res?.result).toMatchObject({
      content: [
        { type: "image", mimeType: "image/png", data: expect.any(String) },
        { type: "text", text: expect.stringContaining("m1") },
      ],
      structuredContent: { id: "m1", mark: { id: "m1" } },
    });
  });

  it("interleaves each note with its crop for a batch of marks", async () => {
    const res = await rpc("tools/call", { name: "get_mark_crop", arguments: { ids: ["m1"] } });
    expect(res?.result).toMatchObject({
      content: [
        { type: "text", text: expect.stringMatching(/^- m1 /) },
        { type: "image", mimeType: "image/png", data: expect.any(String) },
      ],
      structuredContent: { crops: [{ id: "m1" }] },
    });
  });

  it("reports tool failures as isError results the model can read", async () => {
    const res = await rpc("tools/call", { name: "ack_mark", arguments: { id: "m1", status: "resolved" } });
    expect(res?.result).toEqual({
      isError: true,
      content: [{ type: "text", text: "Only humans resolve marks; use status='addressed'." }],
    });
  });

  it("rejects unknown tools, bad params, unknown methods, and malformed requests", async () => {
    expect((await rpc("tools/call", { name: "nope" }))?.error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("Available tools: get_design_guide"),
    });
    expect((await rpc("tools/call", { arguments: {} }))?.error?.code).toBe(-32602);
    expect((await rpc("resources/list"))?.error).toEqual({ code: -32601, message: "Method not found: resources/list" });
    expect(await notify("resources/list")).toBeNull();
    expect((await send([1, 2]))?.error).toEqual({ code: -32600, message: "Invalid Request" });
  });
});

describe("adapters/mcp/server handleMcpLineJson", () => {
  it("maps unparseable JSON to a parse error", async () => {
    expect(JSON.parse((await handleMcpLineJson("{nope", workspace, agentCaller)) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
  });
});

describe("adapters/mcp/server stateless protocol", () => {
  const meta = (version = "2026-07-28") => ({
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientCapabilities": {},
  });
  const ask = (method: string, params = {}) => rpc(method, { ...params, _meta: meta() });
  const stamp = {
    resultType: "complete",
    _meta: { "io.modelcontextprotocol/serverInfo": { name: "desk", title: "Draugh", version: "1.0.0" } },
  };

  it("offers events without a handshake", async () => {
    expect((await ask("server/discover"))?.result).toEqual({
      ...stamp,
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: {}, extensions: { "io.modelcontextprotocol/events": {} } },
      instructions: SERVER_INSTRUCTIONS,
      ttlMs: 300_000,
      cacheScope: "private",
    });
    expect((await ask("events/list"))?.result).toMatchObject({ ...stamp, events: { length: 6 } });
    const polled = await ask("events/poll", { name: "draugh.review.submitted", cursor: null });
    expect(polled?.result).toMatchObject({ ...stamp, events: [], hasMore: false });
    expect((await ask("events/poll", { name: "nope" }))?.error?.code).toBe(-32023);
  });

  it("marks tool results as complete and tool lists as cacheable", async () => {
    expect((await ask("tools/list"))?.result).toMatchObject({ ...stamp, ttlMs: 300_000, tools: TOOL_LIST });
    const called = await ask("tools/call", { name: "get_identity", arguments: {} });
    expect(called?.result).toMatchObject({ ...stamp, content: [{ type: "text" }] });
  });

  it("refuses other versions, missing capabilities and methods the protocol dropped", async () => {
    expect((await rpc("tools/list", { _meta: meta("2099-01-01") }))?.error).toEqual({
      code: -32022,
      message: "Unsupported protocol version",
      data: { supported: ["2026-07-28"], requested: "2099-01-01" },
    });
    const bare = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
    expect((await rpc("tools/list", { _meta: bare }))?.error?.code).toBe(-32602);
    for (const method of ["initialize", "ping"]) expect((await ask(method))?.error?.code).toBe(-32601);
  });

  it("stays silent for notifications", async () => {
    expect(await send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { _meta: meta() } })).toBeNull();
  });

  it("refuses server/discover from older clients", async () => {
    expect((await rpc("server/discover"))?.error?.code).toBe(-32601);
  });
});

describe("adapters/mcp/server runStdioMcp", () => {
  it("answers newline-delimited requests split across chunks and skips notifications", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.setEncoding("utf8");
    runStdioMcp(localMcpHandler(workspace, agentCaller), input, output);
    input.write('\n  \n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":7,');
    input.write('"method":"ping"}\n\n');
    const [line] = await once(output, "data");
    expect(JSON.parse(String(line))).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });

  it("ignores a cancellation for a request it already answered", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const signals: (AbortSignal | undefined)[] = [];
    serveLines(input, output, async (line, signal) => {
      signals.push(signal);
      return line;
    });
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    await once(output, "data");
    input.write('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}\n');
    input.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
    await once(output, "data");
    expect(signals.map((signal) => signal?.aborted)).toEqual([false, false]);
  });

  it("aborts only the request a cancellation names and never answers it", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.setEncoding("utf8");
    const agent = { ...agentCaller, instance: iid("cancels@vps-1") };
    const wait = (id: string, timeoutSec: number) =>
      `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "wait_for_feedback", arguments: { timeoutSec } } })}\n`;
    const cancel = (requestId: string) =>
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } })}\n`;
    runStdioMcp(withMcpBoard(localMcpHandler(workspace, agent), bid("main")), input, output);
    input.write(wait("first", 0));
    await once(output, "data");
    input.write(`${wait("second", 60)}${wait("third", 0.01)}${cancel("second")}${cancel("gone")}`);
    const [line] = await once(output, "data");
    expect(JSON.parse(String(line))).toMatchObject({ id: "third", result: { structuredContent: { items: [] } } });
    await workspace.main.createMark(
      {
        text: "late",
        target: { cardId: card.id, x: 0, y: 0, w: 1, h: 1 },
        anchor: { x: 0, y: 0 },
        strokes: [],
        shapes: [],
      },
      humanCaller,
    );
    input.write(wait("fourth", 0));
    const [found] = await once(output, "data");
    expect(JSON.parse(String(found))).toMatchObject({
      id: "fourth",
      result: { structuredContent: { items: [{ text: "late" }] } },
    });
  });

  it("rejects oversized stdio lines with -32600, discards until newline, and recovers cleanly", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.setEncoding("utf8");
    const lines: string[] = [];
    const waiters: Array<() => void> = [];
    let buf = "";
    output.on("data", (chunk: string) => {
      buf += chunk;
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      lines.push(...parts);
      for (const wake of waiters.splice(0)) wake();
    });
    const nextLine = async () => {
      while (lines.length === 0) await new Promise<void>((wake) => waiters.push(wake));
      return JSON.parse(lines.shift() ?? "");
    };

    runStdioMcp(localMcpHandler(workspace, agentCaller), input, output);

    input.write(`${"x".repeat(MAX_STDIO_LINE_BYTES + 1)}\n`);
    expect(await nextLine()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: `Request line exceeds ${MAX_STDIO_LINE_BYTES} byte limit` },
    });

    const half = "y".repeat(MAX_STDIO_LINE_BYTES / 2 + 1);
    input.write(half);
    input.write(half);
    expect(await nextLine()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: `Request line exceeds ${MAX_STDIO_LINE_BYTES} byte limit` },
    });
    input.write("still-discarded-without-newline");
    input.write('end-of-bad-line\n{"jsonrpc":"2.0","id":99,"method":"ping"}\n');
    expect(await nextLine()).toEqual({ jsonrpc: "2.0", id: 99, result: {} });

    const ping = '{"jsonrpc":"2.0","id":42,"method":"ping"}';
    const exactPing = `${" ".repeat(MAX_STDIO_LINE_BYTES - Buffer.byteLength(ping, "utf8"))}${ping}`;
    expect(Buffer.byteLength(exactPing, "utf8")).toBe(MAX_STDIO_LINE_BYTES);
    input.write(exactPing);
    input.write("\n");
    expect(await nextLine()).toEqual({ jsonrpc: "2.0", id: 42, result: {} });
  });
});

describe("board-scoped MCP", () => {
  const echo = async (line: string) => line;
  const board = bid("side");
  const tool = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "board_snapshot" } };

  it("passes unscoped and main-board requests through byte for byte", async () => {
    const line = JSON.stringify(tool, null, 2);
    expect(await withMcpBoard(echo, null)(line)).toBe(line);
    expect(await withMcpBoard(echo, bid("main"))(line)).toBe(line);
  });

  it("preserves metadata and filters across all event methods and only defaults optional board selectors", async () => {
    const handle = withMcpBoard(echo, board);
    for (const method of ["events/poll", "events/subscribe", "events/unsubscribe"]) {
      const params = {
        name: "draugh.review.submitted",
        cursor: "3",
        arguments: { cardId: "hero" },
        _meta: { trace: "abc" },
      };
      const request = { ...tool, method, params };
      expect(JSON.parse((await handle(JSON.stringify(request))) ?? "")).toEqual({
        ...request,
        params: { ...params, arguments: { cardId: "hero", boardId: board } },
      });
    }
    for (const name of ["list_projects", "settle_board", "unknown"]) {
      const line = JSON.stringify({ ...tool, params: { name } });
      expect(await handle(line)).toBe(line);
    }
    expect(await handle("{invalid")).toBe("{invalid");
    const empty = JSON.stringify({ ...tool, params: { ...tool.params, arguments: null } });
    expect(JSON.parse((await handle(empty)) ?? "")).toMatchObject({ params: { arguments: { boardId: board } } });
    const invalid = JSON.stringify({
      ...tool,
      method: "events/poll",
      params: { name: "draugh.card.written", arguments: null },
    });
    expect(await handle(invalid)).toBe(invalid);
  });

  it("retries failed setup without relaying to main and shares one preparation across parallel calls", async () => {
    let attempts = 0;
    const handle = withMcpBoard(echo, board, async () => {
      if (++attempts <= 2) throw new Error("offline");
    });
    const line = JSON.stringify(tool);
    expect(await handle(JSON.stringify({ ...tool, id: undefined }))).toBeNull();
    expect(JSON.parse((await handle(line)) ?? "")).toMatchObject({
      id: 1,
      error: { code: -32603, message: "Error: offline" },
    });
    const results = await Promise.all([handle(line), handle(line)]);
    expect(attempts).toBe(3);
    for (const result of results)
      expect(JSON.parse(result ?? "")).toMatchObject({ params: { arguments: { boardId: board } } });
  });
});
