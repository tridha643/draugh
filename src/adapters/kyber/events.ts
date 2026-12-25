import { randomBytes } from "node:crypto";
import { Effect, Schema, Stream } from "effect";
import type { Sql } from "postgres";
import { DeskEvent } from "../../domain/api.ts";
import type { InstanceId } from "../../domain/board-ids.ts";
import { boardKey } from "./database.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DeskEvent));
const watch = "select seq from draugh_events where board = $1 order by seq desc limit 1";
const STREAM_PAGE = 1000;
// why: a change wakes kyber.next at once, but each wait holds a watch connection, so >10 Boards and close() wait up to this long
const WATCH_WAIT_MS = 1000;
interface Subscription {
  id: string;
  epoch: string;
}

interface ChangeFeed {
  readonly next: () => Promise<boolean>;
  readonly close: () => Promise<void>;
}

interface Waiter {
  readonly wake: (version: number) => void;
  readonly fail: (cause: unknown) => void;
}

interface WatchSession {
  readonly wait: (seen: number) => Effect.Effect<number>;
  readonly close: () => Promise<void>;
  subscribers: number;
}

const changes = async (sql: Sql, key: string): Promise<ChangeFeed> => {
  const channel = randomBytes(6).readUIntBE(0, 6);
  const [sub] = await sql<
    Subscription[]
  >`select id,epoch from kyber.subscribe(${channel},${watch},array[${key}]::text[])`;
  if (!sub) throw new Error("Kyber subscription failed");
  let cursor = "0";
  return {
    next: async () => {
      const rows = await sql<
        { seq: string }[]
      >`select seq from kyber.next(${channel},${cursor},${WATCH_WAIT_MS},${sub.epoch})`;
      const last = rows.at(-1);
      if (last) cursor = last.seq;
      return last !== undefined;
    },
    close: async () => {
      await sql`select kyber.unsubscribe(${sub.id})`;
    },
  };
};

const openWatchSession = (watchSql: Sql, key: string, onDetach: () => void): WatchSession => {
  let version = 0;
  let polling = false;
  let failed: { readonly cause: unknown } | null = null;
  let subPromise: Promise<ChangeFeed> | null = null;
  let pollPromise: Promise<void> = Promise.resolve();
  const waiters = new Set<Waiter>();

  const drainWaiters = (): Waiter[] => {
    const pending = [...waiters];
    waiters.clear();
    return pending;
  };

  const failSession = (cause: unknown): void => {
    failed = { cause };
    onDetach();
    for (const waiter of drainWaiters()) waiter.fail(cause);
  };

  const runPoll = async (): Promise<void> => {
    try {
      subPromise ??= changes(watchSql, key);
      const sub = await subPromise;
      while (waiters.size !== 0) {
        if (await sub.next()) {
          version += 1;
          for (const waiter of drainWaiters()) waiter.wake(version);
        }
      }
    } catch (cause) {
      failSession(cause);
    } finally {
      polling = false;
    }
  };

  const ensurePolling = (): void => {
    if (polling) return;
    polling = true;
    pollPromise = runPoll();
  };

  const wait = (seen: number): Effect.Effect<number> =>
    Effect.callback<number>((resume) => {
      if (failed !== null) {
        resume(Effect.die(failed.cause));
        return;
      }
      if (version > seen) {
        resume(Effect.succeed(version));
        return;
      }
      const waiter: Waiter = {
        wake: (next) => resume(Effect.succeed(next)),
        fail: (cause) => resume(Effect.die(cause)),
      };
      waiters.add(waiter);
      ensurePolling();
      return Effect.sync(() => {
        waiters.delete(waiter);
      });
    });

  const close = async (): Promise<void> => {
    onDetach();
    await pollPromise;
    const sub = subPromise === null ? null : await subPromise.catch(() => null);
    if (sub !== null) await sub.close().catch(() => undefined);
  };

  return { wait, close, subscribers: 0 };
};

const sharedWatcher = (watchSql: Sql, key: string) => {
  let active: WatchSession | null = null;
  return {
    attach: () => {
      if (active === null) {
        const created = openWatchSession(watchSql, key, () => {
          if (active === created) active = null;
        });
        active = created;
      }
      const session = active;
      session.subscribers += 1;
      return {
        wait: session.wait,
        release: (): Promise<void> => {
          session.subscribers -= 1;
          return session.subscribers === 0 ? session.close() : Promise.resolve();
        },
      };
    },
  };
};

export const eventLog = (sql: Sql, dir: string, watchSql: Sql = sql) => {
  const key = boardKey(dir);
  const watcher = sharedWatcher(watchSql, key);
  const reviews = async (since: number) => {
    // why: one statement reads the page and its head from one database snapshot.
    const [row] = await sql<[{ head: string; items: string[] }]>`select
      (select coalesce(max(seq),0) from draugh_events where board=${key}) as head,
      array(select event from draugh_events where board=${key} and seq>${since}
        and event::json->>'type'='review.submitted' order by seq limit 51) as items`;
    const events = row.items.map((event) => decodeEvent(event));
    const next = events[50];
    if (next === undefined) return { events, head: Number(row.head), floor: 0 };
    return { events: events.slice(0, 50), head: next.seq - 1, floor: 0, more: true };
  };
  const after = async (since: number) => {
    const rows = await sql<
      { event: string }[]
    >`select event from draugh_events where board=${key} and seq>${since} order by seq limit ${STREAM_PAGE}`;
    return rows.map((r) => decodeEvent(r.event));
  };
  return {
    feedbackCursor: (instance: InstanceId) =>
      Effect.promise(async () => {
        const [row] = await sql<
          { seq: string }[]
        >`select seq from draugh_cursors where board=${key} and instance=${instance}`;
        return Number(row?.seq ?? 0);
      }),
    advanceFeedbackCursor: (instance: InstanceId, seq: number) =>
      Effect.promise(async () => {
        // why: old.seq includes competing claims committed while this upsert waited.
        const [row] = await sql<{ previous: string }[]>`
          insert into draugh_cursors(board,instance,seq) values(${key},${instance},${seq})
          on conflict(board,instance) do update set seq=excluded.seq where draugh_cursors.seq < excluded.seq
          returning coalesce(old.seq, 0) as previous`;
        return Number(row?.previous ?? seq);
      }),
    append: (event: DeskEvent) =>
      Effect.promise(async () => {
        await sql`insert into draugh_events(board,seq,event) values(${key},${event.seq},${JSON.stringify(event)}) on conflict do nothing`;
      }),
    replay: (since: number, mode?: "reviews") =>
      Effect.promise(async () => {
        if (mode === "reviews") return reviews(since);
        const rows = await sql<{ seq: string; event: string | null }[]>`
          with recent as (
            select seq, case when seq > ${since}::float8 then event end as event
            from draugh_events where board=${key} order by seq desc limit 1000
          )
          select seq, event from recent where event is not null
            or seq = (select min(seq) from recent) or seq = (select max(seq) from recent)
          order by seq`;
        const events: DeskEvent[] = [];
        for (const row of rows) if (row.event !== null) events.push(decodeEvent(row.event));
        return {
          events,
          head: Number(rows.at(-1)?.seq ?? 0),
          floor: Number(rows[0]?.seq ?? 1) - 1,
        };
      }),
    subscribe: (since: number) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const lease = yield* Effect.acquireRelease(
            Effect.sync(() => watcher.attach()),
            (l) => Effect.promise(() => l.release()),
          );
          let seq = since;
          let behind = false;
          let seen = 0;
          return Stream.fromIterableEffectRepeat(
            Effect.gen(function* () {
              if (!behind) seen = yield* lease.wait(seen);
              const events = yield* Effect.promise(() => after(seq));
              behind = events.length === STREAM_PAGE;
              seq = events.at(-1)?.seq ?? seq;
              return events;
            }),
          );
        }),
      ),
  };
};
