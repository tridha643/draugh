import { Option, Schema } from "effect";
import type { DeskEvent } from "../../domain/api.ts";
import { SavedEvent } from "../../domain/saved-events.ts";
import { parseLine } from "../mcp/json-rpc.ts";
import { statelessHeaders } from "../mcp/stateless.ts";
import { splitSseChunk } from "../../domain/sse-chunks.ts";
import type { CreateBoardRequest } from "../../domain/workspace.ts";
import {
  CliAck,
  CliAsset,
  CliBoard,
  CliCard,
  CliCardWrite,
  CliMarkPage,
  RemoteError,
  type BoardClient,
} from "../../ports/client.ts";

export interface HttpClientOptions {
  readonly url: string;
  readonly token: string | null;
  readonly board: string | null;
  readonly fetchImpl: typeof fetch;
}

const ErrorEnvelope = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) });

export const failureMessage = (status: number, payload: unknown): string =>
  Option.match(Schema.decodeUnknownOption(ErrorEnvelope)(payload), {
    onNone: () => `HTTP ${status}`,
    onSome: ({ error }) => `${error.code}: ${error.message}`,
  });

const failure = async (res: Response): Promise<Error> => {
  const payload: unknown = await res.json().catch(() => null);
  return new RemoteError(res.status, failureMessage(res.status, payload));
};

const decoded = async <A>(schema: Schema.Decoder<A>, res: Response): Promise<A> => {
  if (!res.ok) throw await failure(res);
  const payload: unknown = await res.json();
  Schema.asserts(schema, payload);
  return payload;
};

const unlessNotFound = async <A>(schema: Schema.Decoder<A>, res: Response): Promise<A | null> =>
  res.status === 404 ? null : decoded(schema, res);

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

type Send = (path: string, init?: RequestInit) => Promise<Response>;

const makeSend = (opts: HttpClientOptions): Send => {
  const base = opts.url.replace(/\/+$/, "");
  const auth = {
    ...(opts.token === null ? {} : { authorization: `Bearer ${opts.token}` }),
    ...(opts.board === null ? {} : { "x-desk-board": opts.board }),
  };
  return (path, init = {}) =>
    opts.fetchImpl(`${base}${path}`, {
      ...init,
      redirect: "error",
      headers: { accept: "application/json", ...init.headers, ...auth },
    });
};

// why: a 409 means a concurrent bridge already created this thread's board.
export const ensureRemoteBoard = async (
  opts: HttpClientOptions,
  board: typeof CreateBoardRequest.Type,
): Promise<void> => {
  const res = await makeSend({ ...opts, board: null })("/v1/boards", jsonBody("POST", board));
  if (!res.ok && res.status !== 409) throw await failure(res);
  await res.arrayBuffer();
};

export const fetchDesignGuide = async (opts: HttpClientOptions): Promise<string> => {
  const res = await makeSend(opts)("/guide", { headers: { accept: "text/markdown" } });
  if (!res.ok) throw await failure(res);
  return res.text();
};

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(SavedEvent));

const frameEvent = (frame: string): ReadonlyArray<DeskEvent> =>
  frame
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .flatMap((line) => Option.match(decodeEvent(line.slice(6)), { onNone: () => [], onSome: (e) => [e] }));

async function* sseEvents(response: Promise<Response>, signal: AbortSignal): AsyncGenerator<DeskEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    const res = await response;
    if (!res.ok) throw await failure(res);
    if (res.body === null) return;
    for await (const chunk of res.body) {
      const split = splitSseChunk(buffer, decoder.decode(chunk, { stream: true }));
      buffer = split.pending;
      yield* split.frames.flatMap(frameEvent);
    }
  } catch (err) {
    if (!signal.aborted) throw err;
  }
}

export const httpBoardClient = (opts: HttpClientOptions): BoardClient => {
  const send = makeSend(opts);
  return {
    snapshot: async () => decoded(CliBoard, await send("/v1/board")),
    listMarks: async (query) =>
      decoded(
        CliMarkPage,
        await send(
          `/v1/marks?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))}`,
        ),
      ),
    waitForFeedback: async (waitSeconds) => decoded(CliMarkPage, await send(`/v1/marks?wait=${waitSeconds}`)),
    getCard: async (id, raw) => unlessNotFound(CliCard, await send(`/v1/cards/${id}${raw === true ? "?raw=1" : ""}`)),
    putCard: async (id, req) => decoded(CliCardWrite, await send(`/v1/cards/${id}`, jsonBody("PUT", req))),
    ackMark: async (id, req) => unlessNotFound(CliAck, await send(`/v1/marks/${id}/reply`, jsonBody("POST", req))),
    uploadAsset: async ({ contentType, bytes }) =>
      decoded(
        CliAsset,
        await send("/v1/assets", {
          method: "POST",
          headers: { "content-type": contentType },
          body: new Uint8Array(bytes),
        }),
      ),
    events: (since, signal) => sseEvents(send(`/v1/stream?since=${since}`, { signal }), signal),
  };
};

const decodeRpcReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ jsonrpc: Schema.Literal("2.0") })),
);

const RpcId = Schema.fromJsonString(Schema.Struct({ id: Schema.Union([Schema.String, Schema.Number]) }));

export const forwardMcpLine = (
  opts: HttpClientOptions,
): ((line: string, signal?: AbortSignal) => Promise<string | null>) => {
  const send = makeSend(opts);
  return async (line, signal) => {
    try {
      const headers = { "content-type": "application/json", ...statelessHeaders(line) };
      const res = await send("/mcp", { method: "POST", headers, body: line, signal: signal ?? null });
      if (res.status === 202) return null;
      const answer = await res.text();
      if (res.ok || Option.isSome(decodeRpcReply(answer))) return answer;
      throw new Error(failureMessage(res.status, Option.getOrNull(parseLine(answer))));
    } catch (err) {
      return Option.match(Schema.decodeUnknownOption(RpcId)(line), {
        onNone: () => null,
        onSome: ({ id }) =>
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32603,
              message: `Draugh at ${opts.url} failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          }),
      });
    }
  };
};
