import { Option, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import type { WorkspaceHandlers } from "../../domain/workspace.ts";
import { EVENTS_LIST_RESULT, EVENTS_METHODS } from "./events.ts";
import { TOOLS } from "./tools.ts";
import { ToolError, type ContentBlock, type ToolOutput } from "./tool-output.ts";
import type { McpCallContext, McpTool } from "./tool-definition.ts";
import {
  type JsonRpcId,
  rpcError,
  wrapOkJson,
  parseLine,
  PARSE_ERROR_JSON,
  decodeJsonRpcRequest,
  INVALID_REQUEST_JSON,
  fromOutcome,
} from "./json-rpc.ts";
import { initializeResultJson } from "./initialize.ts";
import { type McpLineHandler, serveLines } from "./line-reader.ts";
import type { ToolListEntry, ToolCallResult } from "./mcp-results.ts";

const ToolCallParamsSchema = Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.Unknown) });

const decodeToolCallParams = Schema.decodeUnknownOption(ToolCallParamsSchema);

const TOOLS_BY_NAME = new Map<string, McpTool>(TOOLS.map((tool) => [tool.name, tool]));
const TOOL_NAMES_LIST = TOOLS.map((t) => t.name).join(", ");

export const TOOL_LIST: ReadonlyArray<ToolListEntry> = TOOLS.map(
  ({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }),
);

const TOOL_LIST_RESULT_JSON = JSON.stringify({ tools: TOOL_LIST });
const PING_RESULT_JSON = "{}";

const toolFailure = (toolName: string, err: unknown): string => {
  if (err instanceof ToolError) return err.message;
  return `${toolName} failed: ${err instanceof Error ? err.message : String(err)}`;
};

const toContent = (out: ToolOutput): ReadonlyArray<ContentBlock> => {
  if (out.blocks !== undefined) return out.blocks;
  const text: ContentBlock = { type: "text", text: out.text };
  return out.image === undefined ? [text] : [{ type: "image", ...out.image }, text];
};

const toolResultJsonCache = new WeakMap<ToolOutput, string>();

const serializeToolOutput = (out: ToolOutput): string => {
  const cached = toolResultJsonCache.get(out);
  if (cached !== undefined) return cached;
  const json = JSON.stringify({ content: toContent(out), structuredContent: out.structured } satisfies ToolCallResult);
  toolResultJsonCache.set(out, json);
  return json;
};

const runToolJson = async (
  tool: McpTool,
  args: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
): Promise<string> => {
  try {
    return serializeToolOutput(await tool.call(args, workspace, caller, callCtx));
  } catch (err) {
    return JSON.stringify({
      isError: true,
      content: [{ type: "text", text: toolFailure(tool.name, err) }],
    } satisfies ToolCallResult);
  }
};

const resolveToolCall = (params: unknown) => {
  const call = decodeToolCallParams(params);
  if (Option.isNone(call)) return { error: "tools/call params must include a string tool name." } as const;
  const tool = TOOLS_BY_NAME.get(call.value.name);
  if (tool === undefined) {
    return { error: `Unknown tool "${call.value.name}". Available tools: ${TOOL_NAMES_LIST}.` } as const;
  }
  return { tool, args: call.value.arguments ?? {} } as const;
};

const handleToolCallJson = async (
  id: JsonRpcId,
  params: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
): Promise<string> => {
  const resolved = resolveToolCall(params);
  if ("error" in resolved) return JSON.stringify(rpcError(id, -32602, resolved.error));
  return wrapOkJson(id, await runToolJson(resolved.tool, resolved.args, workspace, caller, callCtx));
};

const EVENTS_LIST_RESULT_JSON = JSON.stringify(EVENTS_LIST_RESULT);

const SIMPLE_METHODS_JSON = new Map<string, (params: unknown) => string>([
  ["initialize", initializeResultJson],
  ["ping", () => PING_RESULT_JSON],
  ["tools/list", () => TOOL_LIST_RESULT_JSON],
  ["events/list", () => EVENTS_LIST_RESULT_JSON],
]);

export const handleMcpLineJson = async (
  line: string,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
): Promise<string | null> => {
  const parsed = parseLine(line);
  if (Option.isNone(parsed)) return PARSE_ERROR_JSON;
  const request = decodeJsonRpcRequest(parsed.value);
  if (Option.isNone(request)) return INVALID_REQUEST_JSON;
  const { id, method, params } = request.value;
  if (method.startsWith("notifications/")) return null;
  const simple = SIMPLE_METHODS_JSON.get(method);
  if (simple !== undefined) return wrapOkJson(id, simple(params));
  if (method === "tools/call") return handleToolCallJson(id, params, workspace, caller, callCtx);
  const events = EVENTS_METHODS.get(method);
  if (events !== undefined) return JSON.stringify(fromOutcome(id, await events(params, workspace, caller)));
  return id === undefined ? null : JSON.stringify(rpcError(id, -32601, `Method not found: ${method}`));
};

export const localMcpHandler =
  (workspace: WorkspaceHandlers, caller: Caller): McpLineHandler =>
  (line, signal) =>
    handleMcpLineJson(line, workspace, caller, signal && { signal });

export const runStdioMcp = (
  handle: McpLineHandler,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): void => serveLines(input, output, handle);
