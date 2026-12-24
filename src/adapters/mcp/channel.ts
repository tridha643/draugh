import { setTimeout as sleep } from "node:timers/promises";
import { Option, Schema, Struct } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import { channelNotice, type ChannelNotice } from "../../domain/channel-notice.ts";
import { eventNameOf } from "../../domain/events.ts";
import { splitSseChunk } from "../../domain/sse-chunks.ts";
import { BoardId } from "../../domain/workspace.ts";
import { decodeJsonRpcRequest, rpcError, rpcResult } from "./json-rpc.ts";
import { initializeResult } from "./initialize.ts";
import { serveLines } from "./line-reader.ts";
import { withMcpBoard } from "./board-calls.ts";
import { SERVER_INSTRUCTIONS } from "./tools.ts";

const CLAUDE_CHANNEL = "claude/channel";
const CHANNEL_METHOD = "notifications/claude/channel";

export const CHANNEL_INSTRUCTIONS =
  'Draugh pushes one batched review into this session when the human clicks Send to agent (or sends a note or card prompt), as <channel source="draugh" event="review_submitted" board_id=... mark_ids=... count=...>. Drafting stays silent until then. Handle each batch as one turn: answer every mark in mark_ids on board board_id, then ack_mark each with status addressed.';

const DEFAULT_RECONNECT_MS = 3_000;
const DEFAULT_BOARD_REFRESH_MS = 5_000;

interface FollowOptions {
  readonly baseUrl: string;
  readonly token: string | null;
  readonly boardId: BoardId | null;
  readonly since: number | null;
  readonly fetchImpl: typeof fetch;
  readonly signal: AbortSignal;
  readonly reconnectMs?: number;
  readonly boardRefreshMs?: number;
}

export interface ChannelOptions extends FollowOptions {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
}

const authHeaders = (token: string | null): Record<string, string> =>
  token === null ? {} : { Authorization: `Bearer ${token}` };

const channelInitResult = (params: unknown) => {
  const base = initializeResult(params);
  return {
    ...base,
    capabilities: { ...base.capabilities, experimental: { ...base.capabilities.experimental, [CLAUDE_CHANNEL]: {} } },
    instructions: `${SERVER_INSTRUCTIONS} ${CHANNEL_INSTRUCTIONS}`,
  };
};

const requestOf = (line: string) => {
  try {
    return Option.getOrUndefined(decodeJsonRpcRequest(JSON.parse(line)));
  } catch {
    return undefined;
  }
};

const ErrorBody = Schema.Struct({ error: Schema.Struct({ message: Schema.String }) });

const failureText = async (res: Response): Promise<string> => {
  const body = Schema.decodeUnknownOption(ErrorBody)(await res.json().catch(() => null));
  return Option.match(body, { onNone: () => `HTTP ${res.status}`, onSome: ({ error }) => error.message });
};

const postMcp = (opts: FollowOptions, body: string, signal: AbortSignal | null = null): Promise<Response> =>
  opts.fetchImpl(`${opts.baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(opts.token) },
    body,
    signal,
  });

const relay = async (
  opts: FollowOptions,
  line: string,
  id: string | number | null | undefined,
  signal: AbortSignal | undefined,
) => {
  try {
    const res = await postMcp(opts, line, signal);
    if (res.ok) return res.status === 202 ? null : await res.text();
    if (id === undefined) return null;
    return JSON.stringify(rpcError(id, -32603, `Draugh rejected the call: ${await failureText(res)}`));
  } catch (err) {
    if (id === undefined) return null;
    const why = err instanceof Error ? err.message : String(err);
    return JSON.stringify(rpcError(id, -32603, `Draugh is unreachable at ${opts.baseUrl}: ${why}`));
  }
};

export const answerLine = async (opts: ChannelOptions, line: string, signal?: AbortSignal): Promise<string | null> => {
  const request = requestOf(line);
  if (request?.method === "initialize") return JSON.stringify(rpcResult(request.id, channelInitResult(request.params)));
  // why: Claude Code takes no channel messages from a server that answers on the stateless protocol.
  if (request?.method === "server/discover")
    return JSON.stringify(rpcError(request.id, -32601, "Method not found: server/discover"));
  return withMcpBoard((body) => relay(opts, body, request?.id, signal), opts.boardId)(line);
};

const getDecoded = async <S extends Schema.Decoder<unknown>>(
  opts: FollowOptions,
  path: string,
  schema: S,
): Promise<S["Type"]> => {
  const res = await opts.fetchImpl(`${opts.baseUrl}${path}`, { headers: authHeaders(opts.token) });
  return Schema.decodeUnknownSync(schema)(await res.json());
};

const BoardCard = Schema.Struct({ id: Schema.String, title: Schema.String, rev: Schema.optionalKey(Schema.Int) });
const BoardCards = Schema.Struct({ cards: Schema.Array(BoardCard) });

const WorkspaceBoards = Schema.Struct({ boards: Schema.Array(Schema.Struct({ id: BoardId })) });

const boardsToFollow = async (opts: FollowOptions): Promise<ReadonlyArray<BoardId>> => {
  if (opts.boardId !== null) return [opts.boardId];
  const workspace = await getDecoded(opts, "/v1/workspace", WorkspaceBoards);
  return workspace.boards.map((board) => board.id);
};

const Review = Schema.Struct({
  ...Struct.pick(DeskEvent.fields, ["instance", "cardId", "markId", "markIds", "marks", "message"]),
  authorKind: Schema.NullOr(Schema.String),
  markSource: Schema.optionalKey(Schema.String),
});

const ReviewPage = Schema.Struct({
  result: Schema.Struct({
    events: Schema.Array(Schema.Struct({ data: Review })),
    boardGeneration: Schema.optionalKey(Schema.String),
    cursor: Schema.String,
    hasMore: Schema.Boolean,
  }),
});

const pollReviews = async (opts: FollowOptions, boardId: BoardId, cursor: string | null) => {
  const params = { name: eventNameOf("review.submitted"), arguments: { boardId }, cursor };
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/poll", params });
  const res = await postMcp(opts, body, opts.signal);
  return Schema.decodeUnknownSync(ReviewPage)(await res.json()).result;
};

const boardCards = async (opts: FollowOptions, boardId: BoardId) => {
  const board = await getDecoded(opts, `/v1/board?board=${encodeURIComponent(boardId)}`, BoardCards);
  return new Map<string | null, typeof BoardCard.Type>(board.cards.map((card) => [card.id, card]));
};

const noticeFor = async (opts: FollowOptions, boardId: BoardId, review: typeof Review.Type): Promise<ChannelNotice> => {
  const ids = review.markIds ?? [];
  if (ids.length === 0) return channelNotice({ event: review, boardId, marks: [] });
  const cards = await boardCards(opts, boardId).catch(() => null);
  const marks = ids.map((id) => {
    const mark = review.marks?.find((item) => item.id === id) ?? null;
    const cardId = mark === null ? review.cardId : mark.cardId;
    const card = cards?.get(cardId);
    return { id, cardId, cardTitle: card?.title ?? null, cardRev: card?.rev, mark };
  });
  return channelNotice({ event: review, boardId, marks, current: review.markSource === "current" });
};

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(DeskEvent));

export const parseFrame = (frame: string): Option.Option<DeskEvent> => {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length))
    .join("\n");
  return decodeEvent(data);
};

const mayBeReview = (event: DeskEvent): boolean =>
  event.type === "workspace.updated" && event.marksOnly === true && event.authorKind !== "agent";

// why: board main's stream carries every board's signals, and this `since` leaves out main's own events.
const SIGNALS_PATH = `/v1/stream?since=${Number.MAX_SAFE_INTEGER}`;

const readSignals = async (opts: FollowOptions, wake: () => void) => {
  const res = await opts.fetchImpl(`${opts.baseUrl}${SIGNALS_PATH}`, {
    headers: { Accept: "text/event-stream", ...authHeaders(opts.token) },
    signal: opts.signal,
  });
  if (!res.ok || res.body === null) throw new Error(`stream: HTTP ${res.status}`);
  wake();
  let buffer = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const split = splitSseChunk(buffer, chunk);
    buffer = split.pending;
    if (split.frames.some((frame) => Option.exists(parseFrame(frame), mayBeReview))) wake();
  }
};

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => undefined);

type Emit = (notice: ChannelNotice) => void;

const followSignals = async (opts: FollowOptions, wake: () => void): Promise<void> => {
  while (!opts.signal.aborted) {
    try {
      await readSignals(opts, wake);
    } catch {}
    await pause(opts.reconnectMs ?? DEFAULT_RECONNECT_MS, opts.signal);
  }
};

interface Cursor {
  readonly seq: string | null;
  readonly generation?: string | undefined;
}
type Cursors = Map<BoardId, Cursor>;

const nextPage = async (opts: FollowOptions, boardId: BoardId, last: Cursor | undefined) => {
  const page = await pollReviews(opts, boardId, last?.seq ?? null);
  const recreated = last?.generation !== undefined && last.generation !== page.boardGeneration;
  return recreated ? pollReviews(opts, boardId, "0") : page;
};

const deliverReviews = async (opts: FollowOptions, cursors: Cursors, boardId: BoardId, emit: Emit): Promise<void> => {
  try {
    let more = true;
    while (more) {
      const page = await nextPage(opts, boardId, cursors.get(boardId));
      for (const { data } of page.events) {
        if (data.authorKind !== "agent") emit(await noticeFor(opts, boardId, data));
      }
      cursors.set(boardId, { seq: page.cursor, generation: page.boardGeneration });
      more = page.hasMore;
    }
  } catch {}
};

const syncCursors = (cursors: Cursors, listed: ReadonlyArray<BoardId>, since: string | null): void => {
  for (const id of cursors.keys()) if (!listed.includes(id)) cursors.delete(id);
  for (const id of listed) if (!cursors.has(id)) cursors.set(id, { seq: since });
};

export const followReviews = async (opts: FollowOptions, emit: Emit): Promise<void> => {
  const cursors: Cursors = new Map();
  let since = opts.since === null ? null : String(opts.since);
  let woken = new AbortController();
  const signals = followSignals(opts, () => woken.abort());
  while (!opts.signal.aborted) {
    woken = new AbortController();
    const listed = await boardsToFollow(opts).catch(() => null);
    if (listed !== null) {
      syncCursors(cursors, listed, since);
      since = "0";
      await Promise.all(listed.map((id) => deliverReviews(opts, cursors, id, emit)));
    }
    await pause(opts.boardRefreshMs ?? DEFAULT_BOARD_REFRESH_MS, AbortSignal.any([opts.signal, woken.signal]));
  }
  await signals;
};

export const runChannel = async (opts: ChannelOptions): Promise<void> => {
  serveLines(opts.input, opts.output, (line, signal) => answerLine(opts, line, signal));
  await followReviews(opts, (params) => {
    opts.output.write(`${JSON.stringify({ jsonrpc: "2.0", method: CHANNEL_METHOD, params })}\n`);
  });
};
