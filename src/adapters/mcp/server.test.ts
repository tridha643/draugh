import { once } from "node:events";
import { PassThrough } from "node:stream";
import { Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  makeCard,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeGitStore,
  makeFakeHydrator,
  makeFakeWorkspaceStore,
  runWorkspace,
  makeMark,
} from "../../../test/fakes.ts";
import {
  MCP_PROTOCOL_VERSION,
  TOOL_LIST,
  handleMcpLine,
  handleMcpLineJson,
  handleMcpPayload,
  localMcpHandler,
  runStdioMcp,
} from "./server.ts";
import { SERVER_INSTRUCTIONS } from "./tools.ts";

const card = makeCard("hero");
const { workspace } = runWorkspace(
  Layer.mergeAll(
    makeFakeGitStore({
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
});
