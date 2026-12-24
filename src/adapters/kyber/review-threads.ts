import type { Sql } from "postgres";
import { Effect, Schema } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import { reviewNotice } from "../../domain/review-notice.ts";
import type { BoardId, ReviewTurn } from "../../domain/workspace.ts";
import type { ReviewThreads } from "../../ports/workspace.ts";
import { runDatabaseCall } from "./database.ts";

interface DueReview {
  readonly claim: string;
  readonly boardId: string;
  readonly url: string;
  readonly missing: number;
  readonly seq: string;
  readonly event: string;
}

interface HeldRow {
  readonly thread: string | null;
  readonly wasReceiver: string | null;
  readonly wasSeq: string | null;
  readonly receiver: string | null;
  readonly seq: string | null;
}

const POST_TIMEOUT_MS = 10_000;
// why: T3 drops a repeated id for two minutes, so a retry after a lost reply must come sooner than that.
const MAX_RETRY_SECONDS = 60;
// why: a hook can be missing for a moment while T3 Connect restarts, so one 404 does not disconnect the thread.
const MAX_MISSING = 5;
// why: a session asks every few seconds, so one that has been silent for this long has ended.
const RECEIVER_SECONDS = 60;
const SEEN_SECONDS = 15;
const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DeskEvent));

const resumeSeq = (row: HeldRow, receiver: string, seq: number | null): number => {
  if (seq === null) return Number(row.seq);
  // why: a session that takes over must skip what the last one was handed.
  return row.wasReceiver === receiver ? seq : Math.max(seq, Number(row.wasSeq));
};

const turnOf = (row: HeldRow | undefined, receiver: string, seq: number | null): ReviewTurn => {
  if (row?.thread) return { isReceiver: false, seq: Number(row.thread) };
  // why: a Board that was never saved has no row to hold, and no reviews either.
  if (!row?.seq) return { isReceiver: true, seq };
  if (row.receiver !== receiver) return { isReceiver: false, seq: Number(row.seq) };
  return { isReceiver: true, seq: resumeSeq(row, receiver, seq) };
};

export const makeReviewThreads = (
  sql: Sql,
  workspace: string,
  keyOf: (id: BoardId) => string,
  fetchImpl: typeof fetch,
): ReviewThreads => {
  const post = async ({ boardId, url, event }: DueReview): Promise<number> => {
    const review = decodeEvent(event);
    // why: a recreated Board counts from one again, so the time keeps its ids apart from the old Board's.
    const id = `${boardId}:${review.seq}:${review.at}`;
    const body = { id, boardId, seq: review.seq, review: reviewNotice(review, boardId) };
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
      return res.status;
    } catch {
      return 0;
    }
  };

  // why: the claim id keeps a late reply from touching a row that was claimed again or reconnected meanwhile.
  const deliver = async (due: DueReview): Promise<void> => {
    const { claim, missing, seq } = due;
    const status = await post(due);
    if (status >= 200 && status < 300) {
      await sql`update draugh_review_threads set seq=${seq}, attempts=0, missing=0, next_at=now() where claim=${claim}`;
    } else if (status === 404 && missing >= MAX_MISSING) {
      await sql`delete from draugh_review_threads where claim=${claim}`;
    } else {
      await sql`update draugh_review_threads
        set attempts=attempts+1, missing=${status === 404 ? missing + 1 : 0},
          next_at=now() + least(5 * 2 ^ least(attempts, 10), ${MAX_RETRY_SECONDS}) * interval '1 second'
        where claim=${claim}`;
    }
  };

  return {
    connect: (id, url, instance) =>
      runDatabaseCall(() =>
        sql.begin(async (tx) => {
          const board = keyOf(id);
          await tx`select from draugh_boards where board=${board} for update`;
          // why: starting where the last thread or session stopped keeps a review it never received.
          await tx`with last as (delete from draugh_review_threads where board=${board} and url<>${url} returning seq),
              heard as (delete from draugh_review_receivers where board=${board} returning seq, seen_at)
            insert into draugh_review_threads(workspace,board,board_id,url,instance,seq)
            select ${workspace},b.board,${id},${url},${instance},coalesce((select min(seq) from last),
              (select seq from heard where seen_at > now() - ${RECEIVER_SECONDS} * interval '1 second'),b.seq)
            from draugh_boards b where b.board=${board}
            on conflict(board,url) do update set instance=excluded.instance`;
        }),
      ).pipe(Effect.asVoid),
    listen: (id, { receiver, seq, claims }) =>
      runDatabaseCall(async () => {
        const board = keyOf(id);
        const [row] = await sql<HeldRow[]>`
          with thread as (select min(seq) as seq from draugh_review_threads where board=${board}),
          was as (select receiver, seq from draugh_review_receivers where board=${board}),
          held as (
            insert into draugh_review_receivers as r (board, receiver, seq)
            select b.board, ${receiver}, coalesce(${seq}::bigint, b.seq) from draugh_boards b, thread
            where b.board=${board} and thread.seq is null
            on conflict(board) do update set receiver=excluded.receiver, seen_at=now(),
              seq=case when ${seq}::bigint is null and r.seen_at <= now() - ${RECEIVER_SECONDS} * interval '1 second'
                then excluded.seq else r.seq end
            where ${claims} or r.seen_at <= now() - ${RECEIVER_SECONDS} * interval '1 second'
              or (r.receiver=excluded.receiver and r.seen_at <= now() - ${SEEN_SECONDS} * interval '1 second')
            returning receiver, seq)
          select thread.seq as thread, was.receiver as "wasReceiver", was.seq as "wasSeq",
            coalesce(held.receiver, was.receiver) as receiver, coalesce(held.seq, was.seq) as seq
          from thread left join was on true left join held on true`;
        return turnOf(row, receiver, seq);
      }),
    handOver: (id, receiver, seq) =>
      runDatabaseCall(
        () => sql`update draugh_review_receivers set seq=greatest(seq, ${seq}), seen_at=now()
          where board=${keyOf(id)} and receiver=${receiver} returning board`,
      ).pipe(Effect.map(([row]) => row !== undefined)),
    disconnect: (id, url) =>
      runDatabaseCall(() => sql`delete from draugh_review_threads where board=${keyOf(id)} and url=${url}`).pipe(
        Effect.asVoid,
      ),
    dropAll: (instance) =>
      runDatabaseCall(
        () => sql`delete from draugh_review_threads where workspace=${workspace} and instance=${instance}`,
      ).pipe(Effect.asVoid),
    deliver: () =>
      runDatabaseCall(async () => {
        // why: moving next_at claims the row, so another Draugh process on this database skips it while we post.
        const due = await sql<DueReview[]>`
          with due as (
            select t.board, t.url, e.seq, e.event from draugh_review_threads t
            cross join lateral (
              select seq, event from draugh_events where board=t.board and seq>t.seq
                and event::json->>'type'='review.submitted' order by seq limit 1) e
            where t.workspace=${workspace} and t.next_at<=now()
            order by t.next_at limit 16 for update of t skip locked)
          update draugh_review_threads t set claim=gen_random_uuid(), next_at=now() + interval '30 seconds' from due
          where t.board=due.board and t.url=due.url
          returning t.claim, t.board_id as "boardId", t.url, t.missing, due.seq, due.event`;
        await Promise.all(due.map(deliver));
      }),
  };
};
