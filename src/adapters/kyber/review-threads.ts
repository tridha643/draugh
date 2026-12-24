import type { Sql } from "postgres";
import { Effect, Schema } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import { reviewNotice } from "../../domain/channel-notice.ts";
import type { BoardId } from "../../domain/workspace.ts";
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

const POST_TIMEOUT_MS = 10_000;
// why: T3 drops a repeated id for two minutes, so a retry after a lost reply must come sooner than that.
const MAX_RETRY_SECONDS = 60;
// why: a hook can be missing for a moment while T3 Connect restarts, so one 404 does not disconnect the thread.
const MAX_MISSING = 5;
const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DeskEvent));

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
          // why: starting where the last thread stopped keeps a review it never received.
          await tx`with last as (delete from draugh_review_threads where board=${board} and url<>${url} returning seq)
            insert into draugh_review_threads(workspace,board,board_id,url,instance,seq)
            select ${workspace},b.board,${id},${url},${instance},coalesce((select min(seq) from last),b.seq)
            from draugh_boards b where b.board=${board}
            on conflict(board,url) do update set instance=excluded.instance`;
        }),
      ).pipe(Effect.asVoid),
    deliveredSeq: (id) =>
      runDatabaseCall(
        () => sql<{ seq: string | null }[]>`select min(seq) as seq from draugh_review_threads where board=${keyOf(id)}`,
      ).pipe(Effect.map(([row]) => (row?.seq ? Number(row.seq) : null))),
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
