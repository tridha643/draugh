import { setTimeout as sleep } from "node:timers/promises";
import { Option, Schema, Struct } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import { channelNotice, eventNameOf, splitSseChunk, type ChannelNotice } from "../../domain/events.ts";
import { BoardId } from "../../domain/workspace.ts";
import { decodeJsonRpcRequest, initializeResult, rpcError, rpcResult, serveLines, withMcpBoard } from "./server.ts";
import { SERVER_INSTRUCTIONS } from "./tools.ts";

/** Claude Code's channel capability and notification method. */
const CLAUDE_CHANNEL = "claude/channel";
const CHANNEL_METHOD = "notifications/claude/channel";

export const CHANNEL_INSTRUCTIONS =
  'Draugh pushes one batched review into this session when the human clicks Send to agent (or sends a note or card prompt), as <channel source="draugh" event="review_submitted" board_id=... mark_ids=... count=...>. Drafting stays silent until then. Handle each batch as one turn: answer every mark in mark_ids on board board_id, then ack_mark each with status addressed.';

const DEFAULT_RECONNECT_MS = 3_000;
const DEFAULT_BOARD_REFRESH_MS = 5_000;

interface FollowOptions {
  /** A running Draugh, e.g. `http://127.0.0.1:4242`, without a trailing slash. */
  readonly baseUrl: string;
  /** Agent bearer token; `null` relies on loopback/tailnet WhoIs auth. */
  readonly token: string | null;
  /** One board to follow; `null` follows every board in the workspace, including boards created later. */
  readonly boardId: BoardId | null;
  /** Start after this seq on each board found at startup; `null` starts from each board's current seq. */
  readonly since: number | null;
  readonly fetchImpl: typeof fetch;
  /** Stops following; `followReviews` resolves once the notice being written is out. */
  readonly signal: AbortSignal;
  readonly reconnectMs?: number;
  /** The longest a review waits when no live signal announces it. */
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

/** Relays one JSON-RPC message to the daemon's `POST /mcp`; `null` when there is nothing to answer. */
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

/** `initialize` answers locally with the channel capability; everything else goes to the daemon. */
export const answerLine = async (opts: ChannelOptions, line: string, signal?: AbortSignal): Promise<string | null> => {
  const request = requestOf(line);
  if (request?.method === "initialize") return JSON.stringify(rpcResult(request.id, channelInitResult(request.params)));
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

/** The boards to follow right now: the pinned one, or every board the workspace lists. */
const boardsToFollow = async (opts: FollowOptions): Promise<ReadonlyArray<BoardId>> => {
  if (opts.boardId !== null) return [opts.boardId];
  const workspace = await getDecoded(opts, "/v1/workspace", WorkspaceBoards);
  return workspace.boards.map((board) => board.id);
};

const Review = Schema.Struct({
  ...Struct.pick(DeskEvent.fields, ["instance", "cardId", "markId", "markIds", "marks", "message"]),
  authorKind: Schema.NullOr(Schema.String),
  /** Set when an old review's marks were read from the current board. */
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

/** One `events/poll` page of `boardId`'s reviews; a `null` cursor starts from now. */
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

/** The notice for one submitted review batch; a failed title lookup never drops the notification. */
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

/** The `DeskEvent` in one SSE frame, if it carries one. */
export const parseFrame = (frame: string): Option.Option<DeskEvent> => {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length))
    .join("\n");
  return decodeEvent(data);
};

/** Human mark activity on any board, including a submitted review. */
const mayBeReview = (event: DeskEvent): boolean =>
  event.type === "workspace.updated" && event.marksOnly === true && event.authorKind !== "agent";

/** Board `main`'s stream carries every board's `workspace.updated` signals; this `since` leaves out its own events. */
const SIGNALS_PATH = `/v1/stream?since=${Number.MAX_SAFE_INTEGER}`;

/** Reads one SSE connection to its end, calling `wake` once it opens and for each signal that may announce a review. */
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

/** Waits `ms`, or less once `signal` aborts. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => undefined);

type Emit = (notice: ChannelNotice) => void;

/** Holds the channel's only open connection, reopening it until `opts.signal` aborts. */
const followSignals = async (opts: FollowOptions, wake: () => void): Promise<void> => {
  while (!opts.signal.aborted) {
    try {
      await readSignals(opts, wake);
    } catch {
      // Dropped connection, daemon restart, or no free slot: reviews still arrive on the next refresh.
    }
    await pause(opts.reconnectMs ?? DEFAULT_RECONNECT_MS, opts.signal);
  }
};

/** How far one board was read; a different `generation` means it was deleted and recreated under the same id. */
interface Cursor {
  readonly seq: string | null;
  readonly generation?: string | undefined;
}
type Cursors = Map<BoardId, Cursor>;

/** The page after `last`, or the board's first page when the board was recreated. */
const nextPage = async (opts: FollowOptions, boardId: BoardId, last: Cursor | undefined) => {
  const page = await pollReviews(opts, boardId, last?.seq ?? null);
  const recreated = last?.generation !== undefined && last.generation !== page.boardGeneration;
  return recreated ? pollReviews(opts, boardId, "0") : page;
};

/** Emits every review after the board's cursor. A failed poll leaves the cursor for the next refresh. */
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
  } catch {
    // Unreachable daemon or deleted board.
  }
};

/** Forgets boards missing from `listed` and starts each new one at `since`. */
const syncCursors = (cursors: Cursors, listed: ReadonlyArray<BoardId>, since: string | null): void => {
  for (const id of cursors.keys()) if (!listed.includes(id)) cursors.delete(id);
  for (const id of listed) if (!cursors.has(id)) cursors.set(id, { seq: since });
};

/**
 * Emits one notice per human review submitted on any followed board. Boards found at startup start at `since`;
 * a board that appears later replays from its first event, so a review sent before the next refresh still lands.
 * A board that disappears stops being followed.
 */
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

/** Claude Code channel over stdio: a full Draugh MCP server that also pushes submitted reviews as notifications. */
export const runChannel = async (opts: ChannelOptions): Promise<void> => {
  serveLines(opts.input, opts.output, (line, signal) => answerLine(opts, line, signal));
  await followReviews(opts, (params) => {
    opts.output.write(`${JSON.stringify({ jsonrpc: "2.0", method: CHANNEL_METHOD, params })}\n`);
  });
};
