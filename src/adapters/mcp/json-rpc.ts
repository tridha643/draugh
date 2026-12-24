import { Option, Schema } from "effect";
import type { EventsOutcome } from "./events.ts";
import type { McpResult } from "./mcp-results.ts";

const JsonRpcId = Schema.Union([Schema.String, Schema.Number, Schema.Null]);
export type JsonRpcId = typeof JsonRpcId.Type | undefined;

export const JsonRpcRequestSchema = Schema.Struct({
  id: Schema.optional(JsonRpcId),
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
});

export type JsonRpcRequest = typeof JsonRpcRequestSchema.Type;

export const decodeJsonRpcRequest = Schema.decodeUnknownOption(JsonRpcRequestSchema);

interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: Readonly<Record<string, string>>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result?: McpResult;
  readonly error?: JsonRpcError;
}

export const rpcResult = (id: JsonRpcId, result: McpResult): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });

export const rpcError = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

export const fromOutcome = (id: JsonRpcId, outcome: EventsOutcome): JsonRpcResponse =>
  "result" in outcome ? rpcResult(id, outcome.result) : { jsonrpc: "2.0", id, error: outcome.error };

export const wrapOkJson = (id: JsonRpcId, resultJson: string): string =>
  id === undefined
    ? `{"jsonrpc":"2.0","result":${resultJson}}`
    : `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":${resultJson}}`;

export const PARSE_ERROR_JSON = JSON.stringify(rpcError(null, -32700, "Parse error"));
export const INVALID_REQUEST_JSON = JSON.stringify(rpcError(null, -32600, "Invalid Request"));

export const parseLine = (line: string): Option.Option<unknown> => {
  try {
    return Option.some(JSON.parse(line));
  } catch {
    return Option.none();
  }
};

const CancelledParamsSchema = Schema.Struct({ requestId: JsonRpcId });
export const decodeCancelledParams = Schema.decodeUnknownOption(CancelledParamsSchema);
