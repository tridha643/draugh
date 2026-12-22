import { Option, Schema } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import { splitSseChunk } from "../../domain/events.ts";
import type { CreateBoardRequest } from "../../domain/workspace.ts";
import { CliAck, CliAsset, CliBoard, CliCard, CliMarkPage, CliRecord, type BoardClient } from "../../ports/client.ts";

export interface HttpClientOptions {
  /** A running Draugh's origin, e.g. `http://127.0.0.1:4242`. */
  readonly url: string;
  /** Agent bearer token from Account or MCP enrollment; without one, loopback and tailnet callers act as the human. */
  readonly token: string | null;
  /** Sent as `X-Desk-Board`; `null` means board `main`. */
  readonly board: string | null;
  readonly fetchImpl: typeof fetch;
}

const ErrorEnvelope = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) });

/** `code: message` from a Draugh error envelope, else the bare HTTP status. */
export const failureMessage = (status: number, payload: unknown): string =>
  Option.match(Schema.decodeUnknownOption(ErrorEnvelope)(payload), {
    onNone: () => `HTTP ${status}`,
    onSome: ({ error }) => `${error.code}: ${error.message}`,
  });

const failure = async (res: Response): Promise<Error> => {
  const payload: unknown = await res.json().catch(() => null);
  return new Error(failureMessage(res.status, payload));
};

const PRESERVE = { onExcessProperty: "preserve" } as const;

const decoded = async <A>(schema: Schema.Decoder<A>, res: Response): Promise<A> => {
  if (!res.ok) throw await failure(res);
  const payload: unknown = await res.json();
  return Schema.decodeUnknownSync(schema)(payload, PRESERVE);
};

const unlessNotFound = async <A>(schema: Schema.Decoder<A>, res: Response): Promise<A | null> =>
  res.status === 404 ? null : decoded(schema, res);

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

type Send = (path: string, init?: RequestInit) => Promise<Response>;

/** Bearer token and board header on every request to `opts.url`. */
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

/** Concurrent bridges may already have created this thread's board. */
export const ensureRemoteBoard = async (
  opts: HttpClientOptions,
  board: typeof CreateBoardRequest.Type,
): Promise<void> => {
  const res = await makeSend({ ...opts, board: null })("/v1/boards", jsonBody("POST", board));
  if (!res.ok && res.status !== 409) throw await failure(res);
  await res.arrayBuffer();
};

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(DeskEvent));

/** The event in one SSE frame's `data:` line; comments, heartbeats, and unparseable frames carry none. */
const frameEvent = (frame: string): ReadonlyArray<DeskEvent> =>
  frame
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .flatMap((line) => Option.match(decodeEvent(line.slice(6)), { onNone: () => [], onSome: (e) => [e] }));

/** Ends quietly once `signal` aborts, whether before the response arrives or mid-stream. */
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

/** A running Draugh's `/v1/*` API: board commands share its live event bus and feedback cursors. */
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
    putCard: async (id, req) => decoded(CliRecord, await send(`/v1/cards/${id}`, jsonBody("PUT", req))),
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

const RpcId = Schema.fromJsonString(Schema.Struct({ id: Schema.Union([Schema.String, Schema.Number]) }));

/**
 * Forwards one stdio JSON-RPC line to `<url>/mcp`, so a stdio MCP client shares the daemon's event bus.
 * Transport failures become JSON-RPC errors; notifications get no reply either way.
 */
export const forwardMcpLine = (
  opts: HttpClientOptions,
): ((line: string, signal?: AbortSignal) => Promise<string | null>) => {
  const send = makeSend(opts);
  return async (line, signal) => {
    try {
      const headers = { "content-type": "application/json" };
      const res = await send("/mcp", { method: "POST", headers, body: line, signal: signal ?? null });
      if (res.status === 202) return null;
      if (!res.ok) throw await failure(res);
      return await res.text();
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
