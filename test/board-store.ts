import type { TransactionSql } from "postgres";
import { afterAll } from "vitest";
import { connectDatabase } from "../src/adapters/kyber/database.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, type Exit } from "effect";
import type { MarkRecord } from "../src/domain/mark-record.ts";
import { BoardStore, type CommitCardInput, type BoardStoreShape } from "../src/ports/board-store.ts";
import type { AuthStore } from "../src/ports/auth.ts";
import type { EventBus } from "../src/ports/events.ts";
import { boardKey } from "../src/adapters/kyber/database.ts";
import { makeBoardStore } from "../src/adapters/kyber/store.ts";
import { cid, iid, makeFakeAuthStore, makeFakeEventBus, mid } from "./fakes.ts";

const url = process.env["DRAUGH_TEST_DATABASE_URL"];
if (!url) throw new Error("Expected isolated Kyber test database");
export const sql = await connectDatabase(url);
afterAll(() => sql.end());

export const agent = iid("codex@vps-1");
export const human = iid("tri@mac");

export const withTempBoard = async <A>(fn: (dir: string) => Promise<A>): Promise<A> => {
  const dir = mkdtempSync(join(tmpdir(), "desk-kyber-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
export const open = (dir: string): Promise<BoardStoreShape> => run(makeBoardStore(sql, dir));
export const messages = async (dir: string) =>
  (await run((await open(dir)).boardHistory(100))).map((row) => row.message);

export const input = (overrides: Partial<CommitCardInput> = {}): CommitCardInput => ({
  id: cid("welcome"),
  kind: "html",
  title: "Welcome",
  content: "<main>v1</main>",
  baseVersion: null,
  frame: undefined,
  edges: undefined,
  message: "create welcome",
  author: agent,
  idempotencyKey: "k1",
  ...overrides,
});

export const openWithCards = async (dir: string, ids: ReadonlyArray<string>): Promise<BoardStoreShape> => {
  const store = await open(dir);
  for (const id of ids) await run(store.commitCard(input({ id: cid(id), idempotencyKey: id })));
  return store;
};

export const markDraft = (id: string): Omit<MarkRecord, "seq"> => ({
  id: mid(id),
  author: human,
  status: "open",
  text: "tighten",
  target: { cardId: cid("welcome"), x: 0, y: 0, w: 10, h: 10 },
  anchor: { x: 1, y: 1 },
  strokes: [],
  shapes: [],
  replies: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
});

export const errorOf = <A, E>(effect: Effect.Effect<A, E>): Promise<E> => run(Effect.flip(effect));

const countWaiting = async (tx: TransactionSql) => {
  await tx`select pg_stat_clear_snapshot()`;
  const [row] = await tx<{ waiting: number }[]>`
    with recursive blocked(pid) as (
      select pg_backend_pid() union
      select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
    ) select count(*)::int - 1 as waiting from blocked`;
  return row?.waiting ?? 0;
};

export const waitForBlocked = async (tx: TransactionSql, count: number) => {
  while ((await countWaiting(tx)) < count);
};

export const whileLocked = async <A>(dir: string, work: (waitFor: (count: number) => Promise<void>) => Promise<A>) =>
  await sql.begin(async (tx) => {
    await tx`select board from draugh_boards where board=${boardKey(dir)} for update`;
    return { done: await work((count) => waitForBlocked(tx, count)) };
  });

export const race = async <A, E>(
  dir: string,
  writes: ReadonlyArray<Effect.Effect<A, E, AuthStore | BoardStore | EventBus>>,
  bus = makeFakeEventBus(),
): Promise<ReadonlyArray<Exit.Exit<A, E>>> => {
  const stores = await Promise.all(writes.map(() => open(dir)));
  const { exits } = await sql.begin(async (tx) => {
    await tx`select board from draugh_boards where board=${boardKey(dir)} for update`;
    const exits: Array<Promise<Exit.Exit<A, E>>> = [];
    let finished = 0;
    for (const [i, write] of writes.entries()) {
      const exit = Effect.runPromiseExit(
        write.pipe(
          Effect.provideService(BoardStore, stores[i]!),
          Effect.provide(bus.layer),
          Effect.provide(makeFakeAuthStore().layer),
        ),
      );
      exits.push(exit);
      void exit.then(() => (finished += 1));
      while (finished + (await countWaiting(tx)) < exits.length);
    }
    return { exits };
  });
  return await Promise.all(exits);
};
