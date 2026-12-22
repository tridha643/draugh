import { Option } from "effect";
import { MAX_STDIO_LINE_BYTES } from "../../domain/limits.ts";
import { rpcError, type JsonRpcId, parseLine, decodeJsonRpcRequest, decodeCancelledParams } from "./json-rpc.ts";

const LINE_TOO_LARGE_JSON = JSON.stringify(
  rpcError(null, -32600, `Request line exceeds ${MAX_STDIO_LINE_BYTES} byte limit`),
);

export type McpLineHandler = (line: string, signal?: AbortSignal) => Promise<string | null>;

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
