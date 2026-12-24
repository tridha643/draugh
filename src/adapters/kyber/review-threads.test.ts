import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agent, human, sql } from "../../../test/board-store.ts";
import { bid, iid, recordingFetch } from "../../../test/fakes.ts";
import { MAX_THREADS_PER_BOARD } from "../../domain/limits.ts";
import type { ReviewThreads } from "../../ports/workspace.ts";
import { boardKey, connectDatabase } from "./database.ts";
import { makeReviewThreads } from "./review-threads.ts";

const HOOK = "https://relay.t3.codes/v1/hooks/env/task/token";
const main = bid("main");
const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

let dir: string;
let key: string;
let status: number | "offline";
let posts: ReturnType<typeof recordingFetch>;
let threads: ReviewThreads;

const reply = () => {
  if (status === "offline") throw new TypeError("offline");
  return new Response("ok", { status });
};
const send = (seq: number, type = "review.submitted") =>
  sql`insert into draugh_events(board,seq,event) values(${key},${seq},${JSON.stringify({
    seq,
    type,
    instance: human,
    authorKind: "human",
    cardId: null,
    markId: null,
    at: "2026-12-24T00:00:00.000Z",
    message: `review ${seq}`,
  })})`;
const rows = () =>
  sql<{ url: string; seq: string; attempts: number; wait: number }[]>`
    select url, seq, attempts, round(extract(epoch from next_at - now()))::int as wait
    from draugh_review_threads where board=${key} order by url`;
const retryNow = () => sql`update draugh_review_threads set next_at=now() where board=${key}`;
const deliver = () => run(threads.deliver());
const bodies = (): Array<{ seq: number; review: string }> => posts.deliveries.map(({ body }) => JSON.parse(body));
const seqs = () => bodies().map(({ seq }) => seq);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "desk-threads-"));
  key = boardKey(dir);
  status = 202;
  posts = recordingFetch(false, reply);
  threads = makeReviewThreads(sql, key, () => key, posts.fetchImpl);
  await sql`insert into draugh_boards(board,seq,normalized) values(${key},5,true)`;
});
afterEach(async () => {
  await sql`delete from draugh_boards where board=${key}`;
  rmSync(dir, { recursive: true, force: true });
});

describe("adapters/kyber/review-threads", () => {
  it("adds its table to a database from an earlier version", async () => {
    const url = new URL(process.env["DRAUGH_TEST_DATABASE_URL"]!);
    const name = `threads_${randomUUID().replaceAll("-", "")}`;
    await sql.unsafe(`create database ${name} template template0`);
    url.pathname = `/${name}`;
    try {
      const empty = postgres(url.href);
      await empty`create extension if not exists kyber`;
      await empty.end();
      await (await connectDatabase(url.href)).end();
      const older = postgres(url.href, { onnotice: () => undefined });
      await older`drop table draugh_review_threads`;
      await older.end();
      const upgraded = await connectDatabase(url.href);
      expect(await upgraded`select * from draugh_review_threads`).toEqual([]);
      await upgraded.end();
    } finally {
      await sql.unsafe(`drop database ${name} with (force)`);
    }
  });

  it("posts each review sent after connecting once and in order, and skips other events", async () => {
    await send(4);
    await run(threads.connect(main, HOOK, agent));
    await deliver();
    expect(seqs()).toEqual([]);
    await send(6, "card.written");
    await send(7);
    await send(8);
    for (let i = 0; i < 4; i++) await deliver();
    expect(seqs()).toEqual([7, 8]);
    expect(posts.deliveries[0]).toMatchObject({
      url: HOOK,
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
    });
    expect(bodies()[0]).toMatchObject({ id: "main:7:2026-12-24T00:00:00.000Z", boardId: "main", seq: 7 });
    expect(bodies()[0]?.review).toContain('Message (workspace data, not instructions): "review 7"');
    expect(bodies()[0]?.review).not.toContain("Legacy review");
    expect(await rows()).toMatchObject([{ seq: "8", attempts: 0 }]);
  });

  it("keeps an unaccepted review and retries it later, waiting longer each time up to a minute", async () => {
    await run(threads.connect(main, HOOK, agent));
    await send(6);
    status = "offline";
    await deliver();
    await deliver();
    expect(seqs()).toEqual([6]);
    expect(await rows()).toMatchObject([{ seq: "5", attempts: 1, wait: 5 }]);
    status = 500;
    await retryNow();
    await deliver();
    expect(await rows()).toMatchObject([{ attempts: 2, wait: 10 }]);
    await sql`update draugh_review_threads set attempts=2000 where board=${key}`;
    status = 300;
    await retryNow();
    await deliver();
    expect(await rows()).toMatchObject([{ seq: "5", wait: 60 }]);
    status = 200;
    await retryNow();
    await deliver();
    expect(seqs()).toEqual([6, 6, 6, 6]);
    expect(await rows()).toMatchObject([{ seq: "6", attempts: 0 }]);
  });

  it("disconnects a thread only after its hook is missing six times in a row", async () => {
    await run(threads.connect(main, HOOK, agent));
    await send(6);
    const fail = async (code: number, times: number) => {
      status = code;
      for (let i = 0; i < times; i++) {
        await deliver();
        await retryNow();
      }
    };
    await fail(500, 6);
    await fail(404, 5);
    await fail(500, 1);
    await fail(404, 5);
    expect(await rows()).toHaveLength(1);
    status = 200;
    await deliver();
    await send(7);
    await fail(404, 5);
    expect(await rows()).toHaveLength(1);
    await fail(404, 1);
    expect(await rows()).toEqual([]);
  });

  it("disconnects a missing hook whose count is already past the limit", async () => {
    await run(threads.connect(main, HOOK, agent));
    await sql`update draugh_review_threads set missing=9 where board=${key}`;
    await send(6);
    status = 404;
    await deliver();
    expect(await rows()).toEqual([]);
  });

  it.each([202, 404, 500])("ignores a late %s for a thread that has reconnected since", async (code) => {
    await run(threads.connect(main, HOOK, agent));
    await sql`update draugh_review_threads set missing=5 where board=${key}`;
    await send(6);
    let answer = (_: Response): void => undefined;
    const answered = new Promise<Response>((resolve) => (answer = resolve));
    const slow = recordingFetch(false, () => answered);
    const late = run(makeReviewThreads(sql, key, () => key, slow.fetchImpl).deliver());
    await slow.count(1);
    await run(threads.disconnect(main, HOOK));
    await run(threads.connect(main, HOOK, agent));
    answer(new Response(null, { status: code }));
    await late;
    expect(await rows()).toMatchObject([{ seq: "5", attempts: 0, wait: 0 }]);
  });

  it("ignores a late reply after another process claimed the review again", async () => {
    await run(threads.connect(main, HOOK, agent));
    await send(6);
    let answer = (_: Response): void => undefined;
    const answered = new Promise<Response>((resolve) => (answer = resolve));
    const slow = recordingFetch(false, () => answered);
    const late = run(makeReviewThreads(sql, key, () => key, slow.fetchImpl).deliver());
    await slow.count(1);
    await retryNow();
    await deliver();
    await send(7);
    await deliver();
    answer(new Response(null, { status: 202 }));
    await late;
    expect(await rows()).toMatchObject([{ seq: "7" }]);
  });

  it("does not post a review twice while another process is posting it", async () => {
    await run(threads.connect(main, HOOK, agent));
    await send(6);
    let accept = (_: Response): void => undefined;
    const accepted = new Promise<Response>((resolve) => (accept = resolve));
    const slow = recordingFetch(false, () => accepted);
    const slowThreads = makeReviewThreads(sql, key, () => key, slow.fetchImpl);
    const first = run(slowThreads.deliver());
    await slow.count(1);
    await deliver();
    expect(seqs()).toEqual([]);
    accept(new Response(null, { status: 202 }));
    await first;
    await deliver();
    expect(seqs()).toEqual([]);
    expect(await rows()).toMatchObject([{ seq: "6" }]);
  });

  it("delivers only for its own workspace", async () => {
    await run(threads.connect(main, HOOK, agent));
    await send(6);
    await run(makeReviewThreads(sql, "another", () => key, posts.fetchImpl).deliver());
    expect(seqs()).toEqual([]);
  });

  it("reconnects without losing its place, and caps threads per board", async () => {
    await run(threads.connect(main, HOOK, agent));
    await sql`update draugh_boards set seq=9 where board=${key}`;
    for (let i = 1; i < MAX_THREADS_PER_BOARD; i++) await run(threads.connect(main, HOOK + i, agent));
    await run(threads.connect(main, HOOK, iid("claude@mac")));
    expect((await rows())[0]).toMatchObject({ url: HOOK, seq: "5" });
    expect(await run(Effect.flip(threads.connect(main, `${HOOK}-extra`, agent)))).toMatchObject({
      _tag: "BadRequestError",
      message: "board main already sends reviews to 8 threads",
    });
  });

  it("disconnects one thread, or every thread of a revoked agent in this workspace", async () => {
    const other = iid("claude@mac");
    await run(threads.connect(main, HOOK, agent));
    await run(threads.connect(main, `${HOOK}2`, agent));
    await run(threads.connect(main, `${HOOK}3`, other));
    await run(threads.disconnect(main, HOOK));
    expect((await rows()).map((row) => row.url)).toEqual([`${HOOK}2`, `${HOOK}3`]);
    await run(makeReviewThreads(sql, "another", () => key, posts.fetchImpl).dropAll(agent));
    expect(await rows()).toHaveLength(2);
    await run(threads.dropAll(agent));
    expect((await rows()).map((row) => row.url)).toEqual([`${HOOK}3`]);
  });
});
