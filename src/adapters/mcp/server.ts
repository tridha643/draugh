import { Option, Predicate, Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { MAX_STDIO_LINE_BYTES } from "../../domain/limits.ts";
import { DEFAULT_BOARD_ID, type BoardId, type WorkspaceHandlers } from "../../domain/workspace.ts";
import { EVENTS_EXTENSION, EVENTS_LIST_RESULT, EVENTS_METHODS, type EventsOutcome } from "./events.ts";
import { SERVER_INSTRUCTIONS, TOOLS, ToolError, type McpCallContext, type McpTool, type ToolOutput } from "./tools.ts";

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
const CancelledParamsSchema = Schema.Struct({ requestId: JsonRpcId });
const ToolCallParamsSchema = Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.Unknown) });

export const decodeJsonRpcRequest = Schema.decodeUnknownOption(JsonRpcRequestSchema);
const decodeInitParams = Schema.decodeUnknownOption(InitializeParamsSchema);
const decodeCancelledParams = Schema.decodeUnknownOption(CancelledParamsSchema);
const decodeToolCallParams = Schema.decodeUnknownOption(ToolCallParamsSchema);

interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: Readonly<Record<string, string>>;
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

type ExtensionSettings = Readonly<Record<string, Readonly<Record<string, never>>>>;

interface InitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: {
    readonly tools: { readonly listChanged: false };
    /** SEP-3415 extension negotiation. */
    readonly extensions: ExtensionSettings;
    /** The same flags for clients that predate `extensions`, plus `claude/channel` on the channel bridge. */
    readonly experimental: ExtensionSettings;
  };
  readonly serverInfo: { readonly name: string; readonly title: string; readonly version: string };
  readonly instructions: string;
}

type McpResult =
  | InitializeResult
  | Readonly<Record<string, unknown>>
  | ToolCallResult
  | { readonly tools: ReadonlyArray<ToolListEntry> }
  | Readonly<Record<string, never>>;

const TOOLS_BY_NAME = new Map<string, McpTool>(TOOLS.map((tool) => [tool.name, tool]));
const TOOL_NAMES_LIST = TOOLS.map((t) => t.name).join(", ");

export const TOOL_LIST: ReadonlyArray<ToolListEntry> = TOOLS.map(
  ({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }),
);

const TOOL_LIST_RESULT = { tools: TOOL_LIST };
const TOOL_LIST_RESULT_JSON = JSON.stringify(TOOL_LIST_RESULT);
const PING_RESULT: Readonly<Record<string, never>> = {};
const PING_RESULT_JSON = "{}";

const EVENTS_SETTINGS = { [EVENTS_EXTENSION]: {} } satisfies ExtensionSettings;

const makeInitResult = (protocolVersion: string): InitializeResult => ({
  protocolVersion,
  capabilities: { tools: { listChanged: false }, extensions: EVENTS_SETTINGS, experimental: EVENTS_SETTINGS },
  serverInfo: { name: "desk", title: "Draugh", version: "1.0.0" },
  instructions: SERVER_INSTRUCTIONS,
});

const DEFAULT_INIT_RESULT: InitializeResult = makeInitResult(MCP_PROTOCOL_VERSION);
const DEFAULT_INIT_RESULT_JSON: string = JSON.stringify(DEFAULT_INIT_RESULT);

const INIT_RESULTS = new Map<string, InitializeResult>(
  SUPPORTED_PROTOCOL_VERSIONS.map((version) => [version, makeInitResult(version)]),
);

const INIT_RESULTS_JSON = new Map<string, string>(
  [...INIT_RESULTS.entries()].map(([version, result]) => [version, JSON.stringify(result)]),
);

const negotiateVersion = (params: unknown): string => {
  const requested = Option.getOrUndefined(decodeInitParams(params))?.protocolVersion;
  return requested !== undefined && INIT_RESULTS.has(requested) ? requested : MCP_PROTOCOL_VERSION;
};

export const ok = (id: JsonRpcId, result: McpResult): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });

export const rpcError = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const fromOutcome = (id: JsonRpcId, outcome: EventsOutcome): JsonRpcResponse =>
  "result" in outcome ? ok(id, outcome.result) : { jsonrpc: "2.0", id, error: outcome.error };

const wrapOkJson = (id: JsonRpcId, resultJson: string): string =>
  id === undefined
    ? `{"jsonrpc":"2.0","result":${resultJson}}`
    : `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":${resultJson}}`;

const PARSE_ERROR_JSON = JSON.stringify(rpcError(null, -32700, "Parse error"));
const INVALID_REQUEST_JSON = JSON.stringify(rpcError(null, -32600, "Invalid Request"));
const LINE_TOO_LARGE_JSON = JSON.stringify(
  rpcError(null, -32600, `Request line exceeds ${MAX_STDIO_LINE_BYTES} byte limit`),
);

const toolFailure = (toolName: string, err: unknown): string => {
  if (err instanceof ToolError) return err.message;
  return `${toolName} failed: ${err instanceof Error ? err.message : String(err)}`;
};

const toContent = (out: ToolOutput): ReadonlyArray<ContentBlock> => {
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

const runTool = async (
  tool: McpTool,
  args: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
) => {
  try {
    const out = await tool.call(args, workspace, caller, callCtx);
    return { content: toContent(out), structuredContent: out.structured } satisfies ToolCallResult;
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: toolFailure(tool.name, err) }] } satisfies ToolCallResult;
  }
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

const handleToolCall = async (
  id: JsonRpcId,
  params: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
): Promise<JsonRpcResponse> => {
  const resolved = resolveToolCall(params);
  if ("error" in resolved) return rpcError(id, -32602, resolved.error);
  return ok(id, await runTool(resolved.tool, resolved.args, workspace, caller, callCtx));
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

export const initializeResult = (params: unknown): InitializeResult =>
  INIT_RESULTS.get(negotiateVersion(params)) ?? DEFAULT_INIT_RESULT;

const initializeResultJson = (params: unknown): string =>
  INIT_RESULTS_JSON.get(negotiateVersion(params)) ?? DEFAULT_INIT_RESULT_JSON;

const EVENTS_LIST_RESULT_JSON = JSON.stringify(EVENTS_LIST_RESULT);

const SIMPLE_METHODS = new Map<string, (params: unknown) => McpResult>([
  ["initialize", initializeResult],
  ["ping", () => PING_RESULT],
  ["tools/list", () => TOOL_LIST_RESULT],
  ["events/list", () => EVENTS_LIST_RESULT],
]);

const SIMPLE_METHODS_JSON = new Map<string, (params: unknown) => string>([
  ["initialize", initializeResultJson],
  ["ping", () => PING_RESULT_JSON],
  ["tools/list", () => TOOL_LIST_RESULT_JSON],
  ["events/list", () => EVENTS_LIST_RESULT_JSON],
]);

/** `tools/call` and the workspace-backed `events/*` methods; `null` for an unknown method. */
const dispatchCall = async (
  id: JsonRpcId,
  method: string,
  params: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
): Promise<JsonRpcResponse | null> => {
  if (method === "tools/call") return handleToolCall(id, params, workspace, caller, callCtx);
  const events = EVENTS_METHODS.get(method);
  return events === undefined ? null : fromOutcome(id, await events(params, workspace, caller));
};

/** One JSON-RPC message for Streamable HTTP `POST /mcp` and stdio alike; `null` means no response (notification). */
export const handleMcpPayload = async (
  raw: unknown,
  workspace: WorkspaceHandlers,
  caller: Caller,
  callCtx?: McpCallContext,
): Promise<JsonRpcResponse | null> => {
  const request = decodeJsonRpcRequest(raw);
  if (Option.isNone(request)) return rpcError(null, -32600, "Invalid Request");
  const { id, method, params } = request.value;
  if (method.startsWith("notifications/")) return null;
  const simple = SIMPLE_METHODS.get(method);
  if (simple !== undefined) return ok(id, simple(params));
  const called = await dispatchCall(id, method, params, workspace, caller, callCtx);
  if (called !== null) return called;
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
  workspace: WorkspaceHandlers,
  caller: Caller,
): Promise<JsonRpcResponse | null> => {
  const parsed = parseLine(line);
  if (Option.isNone(parsed)) return rpcError(null, -32700, "Parse error");
  return handleMcpPayload(parsed.value, workspace, caller);
};

/** Fast pre-serialized JSON path for Streamable HTTP `POST /mcp` and stdio transports. */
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
  const called = await dispatchCall(id, method, params, workspace, caller, callCtx);
  if (called !== null) return JSON.stringify(called);
  return id === undefined ? null : JSON.stringify(rpcError(id, -32601, `Method not found: ${method}`));
};

/** One JSON-RPC line in, its serialized response (or `null` for a notification) out. */
type McpLineHandler = (line: string, signal?: AbortSignal) => Promise<string | null>;

interface LineReaderState {
  buffer: string;
  bufferBytes: number;
  discarding: boolean;
}

const flushCompleteLine = (
  state: LineReaderState,
  segment: string,
  onLine: (line: string) => void,
  onOversized: () => void,
): void => {
  const totalBytes = state.bufferBytes + Buffer.byteLength(segment, "utf8");
  const raw = totalBytes > MAX_STDIO_LINE_BYTES ? null : state.buffer + segment;
  state.buffer = "";
  state.bufferBytes = 0;
  if (raw === null) {
    onOversized();
    return;
  }
  const trimmed = raw.trim();
  if (trimmed !== "") onLine(trimmed);
};

const bufferTail = (state: LineReaderState, tail: string, onOversized: () => void): void => {
  const nextBytes = state.bufferBytes + Buffer.byteLength(tail, "utf8");
  if (nextBytes > MAX_STDIO_LINE_BYTES) {
    state.buffer = "";
    state.bufferBytes = 0;
    state.discarding = true;
    onOversized();
    return;
  }
  state.buffer += tail;
  state.bufferBytes = nextBytes;
};

const consumeLineChunk = (
  state: LineReaderState,
  chunk: string,
  onLine: (line: string) => void,
  onOversized: () => void,
): void => {
  let rest = chunk;
  if (state.discarding) {
    const nl = rest.indexOf("\n");
    if (nl === -1) return;
    state.discarding = false;
    rest = rest.slice(nl + 1);
  }
  let nl = rest.indexOf("\n");
  while (nl !== -1) {
    flushCompleteLine(state, rest.slice(0, nl), onLine, onOversized);
    rest = rest.slice(nl + 1);
    nl = rest.indexOf("\n");
  }
  bufferTail(state, rest, onOversized);
};

/**
 * Calls `respond` with each non-empty newline-delimited line of `input`, writing any non-null answer to `output`.
 * `notifications/cancelled` aborts the request it names, which then gets no answer.
 * Lines exceeding `MAX_STDIO_LINE_BYTES` are discarded cleanly and answered with a structured JSON-RPC `-32600` error.
 */
export const serveLines = (
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  respond: McpLineHandler,
): void => {
  const state: LineReaderState = { buffer: "", bufferBytes: 0, discarding: false };
  const running = new Map<JsonRpcId, AbortController>();
  const onLine = (line: string): void => {
    const request = Option.getOrUndefined(Option.flatMap(parseLine(line), decodeJsonRpcRequest));
    if (request?.method === "notifications/cancelled") {
      const cancelled = Option.getOrUndefined(decodeCancelledParams(request.params));
      running.get(cancelled?.requestId)?.abort();
      return;
    }
    const abandoned = new AbortController();
    if (request?.id !== undefined) running.set(request.id, abandoned);
    void respond(line, abandoned.signal).then((resp) => {
      running.delete(request?.id);
      if (resp !== null && !abandoned.signal.aborted) output.write(`${resp}\n`);
    });
  };
  const onOversized = (): void => {
    output.write(`${LINE_TOO_LARGE_JSON}\n`);
  };
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => consumeLineChunk(state, chunk, onLine, onOversized));
};

/** Only tools with an optional board selector can inherit the transport's board. */
const boardTools = new Set(
  TOOL_LIST.filter(({ inputSchema }) => {
    const required = inputSchema["required"];
    return (
      Predicate.hasProperty(inputSchema["properties"], "boardId") &&
      !(Array.isArray(required) && required.includes("boardId"))
    );
  }).map(({ name }) => name),
);

const decodeBoardCall = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...JsonRpcRequestSchema.fields,
      params: Schema.Struct({
        name: Schema.String,
        arguments: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
      }),
    }),
  ),
  { onExcessProperty: "preserve" },
);

/** Preserve explicit targets, event filters, metadata and invalid requests for the normal decoder. */
const scopedRequest = (line: string, boardId: BoardId) => {
  const req = Option.getOrNull(decodeBoardCall(line));
  if (req === null) return null;
  const { method, params } = req;
  const scoped =
    method === "tools/call" ? boardTools.has(params.name) : EVENTS_METHODS.has(method) && params.arguments !== null;
  if (!scoped || params.arguments?.["boardId"] !== undefined) return null;
  return { ...req, params: { ...params, arguments: { ...params.arguments, boardId } } };
};

/** Apply the board before forwarding so older stateless daemons also receive an explicit target. */
export const withMcpBoard = (
  handle: McpLineHandler,
  boardId: BoardId | null,
  prepare?: () => Promise<void>,
): McpLineHandler => {
  if (boardId === null || boardId === DEFAULT_BOARD_ID) return handle;
  let ready: Promise<void> | undefined;
  return async (line, signal) => {
    const request = scopedRequest(line, boardId);
    if (request === null) return handle(line, signal);
    try {
      ready ??= prepare?.();
      await ready;
    } catch (err) {
      ready = undefined;
      const { id } = request;
      return id === undefined ? null : JSON.stringify(rpcError(id, -32603, String(err)));
    }
    return handle(JSON.stringify(request), signal);
  };
};

/** Answers stdio lines in-process against `workspace` as `caller`. */
export const localMcpHandler =
  (workspace: WorkspaceHandlers, caller: Caller): McpLineHandler =>
  (line, signal) =>
    handleMcpLineJson(line, workspace, caller, signal && { signal });

/** Newline-delimited JSON-RPC over stdio for `draugh mcp`, answered in-process or forwarded to a running Draugh. */
export const runStdioMcp = (
  handle: McpLineHandler,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): void => serveLines(input, output, handle);
