import { Option, Schema } from "effect";
import type { Caller, DeskApiHandlers } from "../../domain/api.ts";
import { SERVER_INSTRUCTIONS, TOOLS, ToolError, type McpTool, type ToolOutput } from "./tools.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS: ReadonlyArray<string> = [MCP_PROTOCOL_VERSION, "2025-03-26", "2024-11-05"];

const JsonRpcId = Schema.Union([Schema.String, Schema.Number, Schema.Null]);
type JsonRpcId = typeof JsonRpcId.Type | undefined;

const JsonRpcRequestSchema = Schema.Struct({
  id: Schema.optional(JsonRpcId),
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
});

const InitializeParamsSchema = Schema.Struct({ protocolVersion: Schema.optional(Schema.String) });

const ToolCallParamsSchema = Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.Unknown) });

interface JsonRpcError {
  readonly code: number;
  readonly message: string;
}

/** One JSON-RPC 2.0 response; `result` and `error` are mutually exclusive. */
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result?: McpResult;
  readonly error?: JsonRpcError;
}

type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

interface ToolCallResult {
  readonly content: ReadonlyArray<ContentBlock>;
  readonly structuredContent?: ToolOutput["structured"];
  readonly isError?: true;
}

interface ToolListEntry {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: McpTool["inputSchema"];
  readonly annotations: McpTool["annotations"];
}

interface InitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: { readonly tools: { readonly listChanged: false } };
  readonly serverInfo: { readonly name: string; readonly title: string; readonly version: string };
  readonly instructions: string;
}

type McpResult =
  | InitializeResult
  | ToolCallResult
  | { readonly tools: ReadonlyArray<ToolListEntry> }
  | Readonly<Record<string, never>>;

const TOOLS_BY_NAME = new Map<string, McpTool>(TOOLS.map((tool) => [tool.name, tool]));

export const TOOL_LIST: ReadonlyArray<ToolListEntry> = TOOLS.map(
  ({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }),
);

const negotiateVersion = (params: unknown): string => {
  const requested = Option.getOrUndefined(Schema.decodeUnknownOption(InitializeParamsSchema)(params))?.protocolVersion;
  return SUPPORTED_PROTOCOL_VERSIONS.find((version) => version === requested) ?? MCP_PROTOCOL_VERSION;
};

const ok = (id: JsonRpcId, result: McpResult): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });

const rpcError = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const toolFailure = (toolName: string, err: unknown): string => {
  if (err instanceof ToolError) return err.message;
  return `${toolName} failed: ${err instanceof Error ? err.message : String(err)}`;
};

const toContent = (out: ToolOutput): ReadonlyArray<ContentBlock> => {
  const text: ContentBlock = { type: "text", text: out.text };
  return out.image === undefined ? [text] : [{ type: "image", ...out.image }, text];
};

const runTool = async (tool: McpTool, args: unknown, handlers: DeskApiHandlers, caller: Caller) => {
  try {
    const out = await tool.call(args, handlers, caller);
    return { content: toContent(out), structuredContent: out.structured } satisfies ToolCallResult;
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: toolFailure(tool.name, err) }] } satisfies ToolCallResult;
  }
};

const handleToolCall = async (
  id: JsonRpcId,
  params: unknown,
  handlers: DeskApiHandlers,
  caller: Caller,
): Promise<JsonRpcResponse> => {
  const call = Schema.decodeUnknownOption(ToolCallParamsSchema)(params);
  if (Option.isNone(call)) return rpcError(id, -32602, "tools/call params must include a string tool name.");
  const tool = TOOLS_BY_NAME.get(call.value.name);
  if (tool === undefined) {
    const names = TOOLS.map((t) => t.name).join(", ");
    return rpcError(id, -32602, `Unknown tool "${call.value.name}". Available tools: ${names}.`);
  }
  return ok(id, await runTool(tool, call.value.arguments ?? {}, handlers, caller));
};

const initializeResult = (params: unknown): InitializeResult => ({
  protocolVersion: negotiateVersion(params),
  capabilities: { tools: { listChanged: false } },
  serverInfo: { name: "desk", title: "Desk", version: "1.0.0" },
  instructions: SERVER_INSTRUCTIONS,
});

const SIMPLE_METHODS = new Map<string, (params: unknown) => McpResult>([
  ["initialize", initializeResult],
  ["ping", () => ({})],
  ["tools/list", () => ({ tools: TOOL_LIST })],
]);

/** One JSON-RPC message for Streamable HTTP `POST /mcp` and stdio alike; `null` means no response (notification). */
export const handleMcpPayload = async (
  raw: unknown,
  handlers: DeskApiHandlers,
  caller: Caller,
): Promise<JsonRpcResponse | null> => {
  const request = Schema.decodeUnknownOption(JsonRpcRequestSchema)(raw);
  if (Option.isNone(request)) return rpcError(null, -32600, "Invalid Request");
  const { id, method, params } = request.value;
  if (method.startsWith("notifications/")) return null;
  const simple = SIMPLE_METHODS.get(method);
  if (simple !== undefined) return ok(id, simple(params));
  if (method === "tools/call") return handleToolCall(id, params, handlers, caller);
  return id === undefined ? null : rpcError(id, -32601, `Method not found: ${method}`);
};

const parseLine = (line: string): Option.Option<unknown> => {
  try {
    return Option.some(JSON.parse(line));
  } catch {
    return Option.none();
  }
};

export const handleMcpLine = async (
  line: string,
  handlers: DeskApiHandlers,
  caller: Caller,
): Promise<JsonRpcResponse | null> => {
  const parsed = parseLine(line);
  if (Option.isNone(parsed)) return rpcError(null, -32700, "Parse error");
  return handleMcpPayload(parsed.value, handlers, caller);
};

/** Newline-delimited JSON-RPC over stdio for a local `desk mcp` bridge. */
export const runStdioMcp = (
  handlers: DeskApiHandlers,
  caller: Caller,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): void => {
  let buffer = "";
  const respond = (line: string): void => {
    void handleMcpLine(line, handlers, caller).then((resp) => {
      if (resp !== null) output.write(`${JSON.stringify(resp)}\n`);
    });
  };
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines.map((l) => l.trim()).filter((l) => l !== "")) respond(line);
  });
};
