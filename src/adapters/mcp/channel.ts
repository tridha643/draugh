import { setTimeout as sleep } from "node:timers/promises";
import { Option, Schema } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import {
  channelNotice,
  isChannelEvent,
  markDigest,
  splitSseChunk,
  type ChannelMarkItem,
  type ChannelNotice,
} from "../../domain/events.ts";
import { BoardId } from "../../domain/workspace.ts";
import { decodeJsonRpcRequest, initializeResult, ok, rpcError, serveLines, withMcpBoard } from "./server.ts";
import { SERVER_INSTRUCTIONS } from "./tools.ts";

/** Claude Code's channel capability and notification method. */
const CLAUDE_CHANNEL = "claude/channel";
const CHANNEL_METHOD = "notifications/claude/channel";

export const CHANNEL_INSTRUCTIONS =
  'Draugh pushes one batched review into this session when the human clicks Send to agent (or sends a note or card prompt), as <channel source="draugh" event="review_submitted" board_id=... mark_ids=... count=...>. Drafting stays silent until then. Handle each batch as one turn: answer every mark in mark_ids on board board_id, then ack_mark each with status addressed.';

const DEFAULT_RECONNECT_MS = 3_000;
const DEFAULT_BOARD_REFRESH_MS = 5_000;

export interface FollowOptions {
  /** A running Draugh, e.g. `http://127.0.0.1:4242`, without a trailing slash. */
  readonly baseUrl: string;
  /** Agent bearer token; `null` relies on loopback/tailnet WhoIs auth. */
  readonly token: string | null;
  /** One board to follow; `null` follows every board in the workspace, including boards created later. */
  readonly boardId: BoardId | null;
  /** Start after this seq on each board found at startup; `null` starts from each board's current seq. */
  readonly since: number | null;
  readonly fetchImpl: typeof fetch;
  /** Stops every stream; `followReviews` resolves once they have. */
  readonly signal: AbortSignal;
  readonly reconnectMs?: number;
  /** How often the workspace's board list is re-read when following every board. */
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

/** Relays one JSON-RPC message to the daemon's `POST /mcp`; `null` when there is nothing to answer. */
const relay = async (opts: FollowOptions, line: string, id: string | number | null | undefined) => {
  try {
    const res = await opts.fetchImpl(`${opts.baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(opts.token) },
      body: line,
    });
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
export const answerLine = async (opts: ChannelOptions, line: string): Promise<string | null> => {
  const request = requestOf(line);
  if (request?.method === "initialize") return JSON.stringify(ok(request.id, channelInitResult(request.params)));
  return withMcpBoard((body) => relay(opts, body, request?.id), opts.boardId)(line);
};

const getDecoded = async <S extends Schema.Decoder<unknown>>(
  opts: FollowOptions,
  path: string,
  schema: S,
): Promise<S["Type"]> => {
  const res = await opts.fetchImpl(`${opts.baseUrl}${path}`, { headers: authHeaders(opts.token) });
  return Schema.decodeUnknownSync(schema)(await res.json());
};

const boardParam = (boardId: BoardId): string => `board=${encodeURIComponent(boardId)}`;

const BoardHead = Schema.Struct({
  seq: Schema.Int,
  cards: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
});

const readBoard = (opts: FollowOptions, boardId: BoardId) =>
  getDecoded(opts, `/v1/board?${boardParam(boardId)}`, BoardHead);

const WorkspaceBoards = Schema.Struct({ boards: Schema.Array(Schema.Struct({ id: BoardId })) });

/** The boards to follow right now: the pinned one, or every board the workspace lists. */
const boardsToFollow = async (opts: FollowOptions): Promise<ReadonlyArray<BoardId>> => {
  if (opts.boardId !== null) return [opts.boardId];
  const workspace = await getDecoded(opts, "/v1/workspace", WorkspaceBoards);
  return workspace.boards.map((board) => board.id);
};

const MarkPage = Schema.Struct({
  marks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      status: Schema.String,
      author: Schema.String,
      target: Schema.Struct({
        cardId: Schema.NullOr(Schema.String),
        element: Schema.optionalKey(Schema.Struct({ selector: Schema.String, textSnippet: Schema.String })),
      }),
    }),
  ),
});

type PageMark = (typeof MarkPage.Type)["marks"][number];

const readAllMarks = async (opts: FollowOptions, boardId: BoardId): Promise<ReadonlyMap<string, PageMark>> => {
  const page = await getDecoded(opts, `/v1/annotations?${boardParam(boardId)}&includeResolved=true`, MarkPage);
  return new Map(page.marks.map((item) => [item.id, item]));
};

const cardTitles = async (opts: FollowOptions, boardId: BoardId): Promise<ReadonlyMap<string | null, string>> => {
  const board = await readBoard(opts, boardId);
  return new Map(board.cards.map((card) => [card.id, card.title]));
};

/** The notice for one submitted review batch; lookups are best-effort so a failed read never drops the notification. */
const noticeFor = async (opts: FollowOptions, boardId: BoardId, event: DeskEvent): Promise<ChannelNotice> => {
  const ids = event.markIds ?? [];
  if (ids.length === 0) return channelNotice({ event, boardId, marks: [] });
  if (event.marks !== undefined) {
    const titles = await cardTitles(opts, boardId).catch(() => new Map<string | null, string>());
    const marks = event.marks.map((mark) => ({
      id: mark.id,
      cardId: mark.cardId,
      cardTitle: titles.get(mark.cardId) ?? null,
      mark,
    }));
    return channelNotice({ event, boardId, marks });
  }
  const [byId, titles] = await Promise.all([
    readAllMarks(opts, boardId).catch(() => new Map<string, PageMark>()),
    cardTitles(opts, boardId).catch(() => new Map<string | null, string>()),
  ]);
  const marks: ReadonlyArray<ChannelMarkItem> = ids.map((id) => {
    const found = byId.get(id);
    const cardId = found === undefined ? event.cardId : found.target.cardId;
    return {
      id,
      cardId,
      cardTitle: titles.get(cardId) ?? null,
      mark: found === undefined ? null : markDigest(found),
    };
  });
  return channelNotice({ event, boardId, marks, current: true });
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

/** Reads one SSE connection to its end, handing each event to `onEvent` in order. */
const readStream = async (
  opts: FollowOptions,
  board: { readonly id: BoardId; readonly since: number; readonly signal: AbortSignal },
  onEvent: (event: DeskEvent) => Promise<void>,
) => {
  const res = await opts.fetchImpl(`${opts.baseUrl}/v1/stream?${boardParam(board.id)}&since=${board.since}`, {
    headers: { Accept: "text/event-stream", ...authHeaders(opts.token) },
    signal: board.signal,
  });
  if (!res.ok || res.body === null) throw new Error(`stream: HTTP ${res.status}`);
  let buffer = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const split = splitSseChunk(buffer, chunk);
    buffer = split.pending;
    for (const event of split.frames.flatMap((frame) => Option.toArray(parseFrame(frame)))) await onEvent(event);
  }
};

/** Waits `ms`, or less once `signal` aborts. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => undefined);

type Emit = (notice: ChannelNotice) => void;

/** Follows one board's SSE stream, reconnecting with `?since=<last seq>` until `signal` aborts. */
const followBoard = async (
  opts: FollowOptions,
  boardId: BoardId,
  since: number | null,
  signal: AbortSignal,
  emit: Emit,
): Promise<void> => {
  const cursor = { seq: since };
  const onEvent = async (event: DeskEvent): Promise<void> => {
    if (isChannelEvent(event)) emit(await noticeFor(opts, boardId, event));
    cursor.seq = Math.max(cursor.seq ?? 0, event.seq);
  };
  while (!signal.aborted) {
    try {
      cursor.seq ??= (await readBoard(opts, boardId)).seq;
      await readStream(opts, { id: boardId, since: cursor.seq, signal }, onEvent);
    } catch {
      // Dropped connection or daemon restart: retry from the cursor after a pause.
    }
    await pause(opts.reconnectMs ?? DEFAULT_RECONNECT_MS, signal);
  }
};

type Followers = Map<BoardId, { readonly stop: AbortController; readonly done: Promise<void> }>;

/** Stops following boards missing from `listed` and starts a follower at `since` for each new one. */
const syncFollowers = (
  opts: FollowOptions,
  followers: Followers,
  listed: ReadonlyArray<BoardId>,
  since: number | null,
  emit: Emit,
): void => {
  for (const [id, follower] of followers) {
    if (listed.includes(id)) continue;
    follower.stop.abort();
    followers.delete(id);
  }
  for (const id of listed.filter((board) => !followers.has(board))) {
    const stop = new AbortController();
    const done = followBoard(opts, id, since, AbortSignal.any([opts.signal, stop.signal]), emit);
    followers.set(id, { stop, done });
  }
};

/**
 * Emits one notice per human review submitted on any followed board. Boards found at startup start at `since`;
 * a board that appears later replays from its first event, so a review sent before the next refresh still lands.
 * A board that disappears stops being followed.
 */
export const followReviews = async (opts: FollowOptions, emit: Emit): Promise<void> => {
  const followers: Followers = new Map();
  let since = opts.since;
  while (!opts.signal.aborted) {
    const listed = await boardsToFollow(opts).catch(() => null);
    if (listed !== null) {
      syncFollowers(opts, followers, listed, since, emit);
      since = 0;
    }
    await pause(opts.boardRefreshMs ?? DEFAULT_BOARD_REFRESH_MS, opts.signal);
  }
  await Promise.all([...followers.values()].map((follower) => follower.done));
};

/** Claude Code channel over stdio: a full Draugh MCP server that also pushes submitted reviews as notifications. */
export const runChannel = async (opts: ChannelOptions): Promise<void> => {
  serveLines(opts.input, opts.output, (line) => answerLine(opts, line));
  await followReviews(opts, (params) => {
    opts.output.write(`${JSON.stringify({ jsonrpc: "2.0", method: CHANNEL_METHOD, params })}\n`);
  });
};
