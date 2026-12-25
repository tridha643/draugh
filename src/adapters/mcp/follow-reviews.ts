import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Option, Schema } from "effect";
import type { DeskEvent } from "../../domain/api.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import { formatReview } from "../../domain/review-notice.ts";
import { SavedBoardId, SavedEvent } from "../../domain/saved-events.ts";
import { eventNameOf } from "../../domain/events.ts";
import { splitSseChunk } from "../../domain/sse-chunks.ts";
import type { BoardId } from "../../domain/workspace.ts";
import { pageOfReviews, Review } from "./review-page.ts";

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

const authHeaders = (token: string | null): Record<string, string> =>
  token === null ? {} : { Authorization: `Bearer ${token}` };

const postMcp = (opts: FollowOptions, body: string): Promise<Response> =>
  opts.fetchImpl(`${opts.baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(opts.token) },
    body,
    signal: opts.signal,
  });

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

const WorkspaceBoards = Schema.Struct({ boards: Schema.Array(Schema.Struct({ id: SavedBoardId })) });

const boardsToFollow = async (opts: FollowOptions): Promise<ReadonlyArray<BoardId>> => {
  if (opts.boardId !== null) return [opts.boardId];
  const workspace = await getDecoded(opts, "/v1/workspace", WorkspaceBoards);
  return workspace.boards.map((board) => board.id);
};

// why: each review is decoded on its own, so one that cannot be read does not hold back the rest.
const ReviewResponse = Schema.Struct({ result: pageOfReviews(Schema.Unknown) });
const Refusal = Schema.Struct({ error: Schema.Struct({ message: Schema.String }) });

class RefusedPoll extends Error {}

// why: this follows every board, so it never claims one from a session that connected to it or changed it.
const SESSION = { id: `watch-${randomUUID()}`, claims: false };

const pollReviews = async (opts: FollowOptions, boardId: BoardId, cursor: string | null) => {
  const params = { name: eventNameOf("review.submitted"), arguments: { boardId }, cursor, session: SESSION };
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/poll", params });
  const res = await postMcp(opts, body);
  const reply: unknown = await res.json();
  const refusal = Schema.decodeUnknownOption(Refusal)(reply);
  if (Option.isSome(refusal)) throw new RefusedPoll(refusal.value.error.message);
  return Schema.decodeUnknownSync(ReviewResponse)(reply).result;
};

const boardCards = async (opts: FollowOptions, boardId: BoardId) => {
  const board = await getDecoded(opts, `/v1/board?board=${encodeURIComponent(boardId)}`, BoardCards);
  return new Map<string | null, typeof BoardCard.Type>(board.cards.map((card) => [card.id, card]));
};

const noticeFor = async (opts: FollowOptions, boardId: BoardId, review: Review): Promise<string> => {
  const ids = review.markIds ?? [];
  if (ids.length === 0) return formatReview({ event: review, boardId, marks: [] });
  const cards = await boardCards(opts, boardId).catch(() => null);
  const marks = ids.map((id) => {
    const mark = review.marks?.find((item) => item.id === id) ?? null;
    const cardId = mark === null ? review.cardId : mark.cardId;
    const card = cards?.get(cardId);
    return { id, cardId, cardTitle: card?.title ?? null, cardRev: card?.rev, mark };
  });
  return formatReview({ event: review, boardId, marks, current: review.markSource === "current" });
};

const announce = async (opts: FollowOptions, boardId: BoardId, data: unknown): Promise<string | null> => {
  const review = Schema.decodeUnknownOption(Review)(data);
  if (Option.isNone(review))
    return `A review on board ${escapeHtml(boardId)} could not be read here. Call list_marks on that board to see its marks.`;
  return review.value.authorKind === "agent" ? null : noticeFor(opts, boardId, review.value);
};

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(SavedEvent));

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

type Emit = (notice: string) => void;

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
  readonly refusal?: string;
}
type Cursors = Map<BoardId, Cursor>;

const nextPage = async (opts: FollowOptions, boardId: BoardId, last: Cursor | undefined) => {
  const page = await pollReviews(opts, boardId, last?.seq ?? null);
  const recreated = last?.generation !== undefined && last.generation !== page.boardGeneration;
  return recreated ? pollReviews(opts, boardId, "0") : page;
};

// why: every poll meets the same refusal, so it is said once until a poll works again.
const reportRefusal = (cursors: Cursors, boardId: BoardId, refusal: string, emit: Emit): void => {
  const last = cursors.get(boardId);
  if (last === undefined || last.refusal === refusal) return;
  cursors.set(boardId, { ...last, refusal });
  emit(`Draugh keeps trying, but cannot get reviews on board ${escapeHtml(boardId)}: ${escapeHtml(refusal)}`);
};

const deliverReviews = async (opts: FollowOptions, cursors: Cursors, boardId: BoardId, emit: Emit): Promise<void> => {
  try {
    let more = true;
    while (more) {
      const page = await nextPage(opts, boardId, cursors.get(boardId));
      for (const { data } of page.events) {
        const notice = await announce(opts, boardId, data);
        if (notice !== null) emit(notice);
      }
      cursors.set(boardId, { seq: page.cursor, generation: page.boardGeneration });
      more = page.hasMore;
    }
  } catch (err) {
    if (err instanceof RefusedPoll) reportRefusal(cursors, boardId, err.message, emit);
  }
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
