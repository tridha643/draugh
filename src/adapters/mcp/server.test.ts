import { once } from "node:events";
import { PassThrough } from "node:stream";
import { Layer } from "effect";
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
  makeFakeHydrator,
  makeFakeWorkspaceStore,
  runWorkspace,
  makeMark,
} from "../../../test/fakes.ts";
import { MAX_STDIO_LINE_BYTES } from "../../domain/limits.ts";
import {
  MCP_PROTOCOL_VERSION,
  TOOL_LIST,
  handleMcpLine,
  handleMcpLineJson,
  handleMcpPayload,
  localMcpHandler,
  runStdioMcp,
  serveLines,
  withMcpBoard,
} from "./server.ts";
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
    makeFakeHydrator([]).layer,
    makeFakeAuthStore().layer,
    makeFakeWorkspaceStore().layer,
  ),
);

const rpc = (method: string, params?: unknown) =>
  handleMcpPayload({ jsonrpc: "2.0", id: 1, method, params }, workspace, agentCaller);

const notify = (method: string) => handleMcpPayload({ jsonrpc: "2.0", method }, workspace, agentCaller);

describe("adapters/mcp/server handleMcpPayload", () => {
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
    expect(await notify("notifications/initialized")).toBeNull();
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
    expect((await handleMcpPayload([1, 2], workspace, agentCaller))?.error?.code).toBe(-32600);
  });
});

describe("adapters/mcp/server handleMcpLine", () => {
  it("maps unparseable JSON to a parse error", async () => {
    expect((await handleMcpLine("{nope", workspace, agentCaller))?.error).toEqual({
      code: -32700,
      message: "Parse error",
    });
  });

  it("answers a parsed request", async () => {
    expect(await handleMcpLine('{"jsonrpc":"2.0","id":1,"method":"ping"}', workspace, agentCaller)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {},
    });
  });

  it("reports unknown methods on the pre-serialized path and stays silent for unknown notifications", async () => {
    const unknown = await handleMcpLineJson('{"jsonrpc":"2.0","id":5,"method":"nope"}', workspace, agentCaller);
    expect(JSON.parse(unknown ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 5,
      error: { code: -32601, message: "Method not found: nope" },
    });
    expect(await handleMcpLineJson('{"jsonrpc":"2.0","method":"nope"}', workspace, agentCaller)).toBeNull();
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
    const utf8 = Buffer.from('{"jsonrpc":"2.0","id":"😀","method":"ping"}\n', "utf8");
    const split = utf8.indexOf(0xf0) + 2;
    input.write(utf8.subarray(0, split));
    input.write(utf8.subarray(split));
    const [emoji] = await once(output, "data");
    expect(JSON.parse(String(emoji))).toEqual({ jsonrpc: "2.0", id: "😀", result: {} });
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

    // 1. Complete line exceeding MAX_STDIO_LINE_BYTES in one chunk.
    input.write(`${"x".repeat(MAX_STDIO_LINE_BYTES + 1)}\n`);
    expect(await nextLine()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: `Request line exceeds ${MAX_STDIO_LINE_BYTES} byte limit` },
    });

    // 2. Unterminated oversized stream across multiple chunks: emits one error, discards until newline, then answers next ping.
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

    // 3. Exact boundary line (<= MAX_STDIO_LINE_BYTES) split before its newline is buffered and answered cleanly.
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
