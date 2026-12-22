import { Option, Predicate, Schema } from "effect";
import { DEFAULT_BOARD_ID, type BoardId } from "../../domain/workspace.ts";
import { EVENTS_METHODS } from "./events.ts";
import { TOOL_LIST } from "./server.ts";
import { JsonRpcRequestSchema, rpcError } from "./json-rpc.ts";
import type { McpLineHandler } from "./line-reader.ts";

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

const scopedRequest = (line: string, boardId: BoardId) => {
  const req = Option.getOrNull(decodeBoardCall(line));
  if (req === null) return null;
  const { method, params } = req;
  const scoped =
    method === "tools/call" ? boardTools.has(params.name) : EVENTS_METHODS.has(method) && params.arguments !== null;
  if (!scoped || params.arguments?.["boardId"] !== undefined) return null;
  return { ...req, params: { ...params, arguments: { ...params.arguments, boardId } } };
};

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
