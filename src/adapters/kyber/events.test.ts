import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import postgres from "postgres";
import { Deferred, Effect, Exit, Fiber, Scope, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { open, run, sql, withTempBoard } from "../../../test/board-store.ts";
import { bid, makeEvent } from "../../../test/fakes.ts";
import { boardKey, connectDatabase, connectWatchDatabase } from "./database.ts";
import { eventLog } from "./events.ts";
import { makeWorkspaceStore } from "./workspace.ts";

const testUrl = (): string => {
  const url = process.env["DRAUGH_TEST_DATABASE_URL"];
  if (!url) throw new Error("Expected isolated Kyber test database");
  return url;
};

interface QueryCounter {
  subscribes: number;
  unsubscribes: number;
  nexts: number;
  reads: number;
  readonly events: EventEmitter;
}

const instrumentedDb = (max = 10, applicationName?: string) => {
  const counter: QueryCounter = {
    subscribes: 0,
    unsubscribes: 0,
    nexts: 0,
    reads: 0,
    events: new EventEmitter(),
  };
  const db = postgres(testUrl(), {
    max,
    onnotice: () => {},
    ...(applicationName === undefined ? {} : { connection: { application_name: applicationName } }),
    debug: (_, query) => {
      if (query.includes("kyber.subscribe")) {
        counter.subscribes += 1;
        counter.events.emit("subscribe", counter.subscribes);
      }
      if (query.includes("kyber.unsubscribe")) {
        counter.unsubscribes += 1;
        counter.events.emit("unsubscribe", counter.unsubscribes);
      }
      if (query.includes("kyber.next")) {
        counter.nexts += 1;
        counter.events.emit("next", counter.nexts);
      }
      if (query.includes("select event from draugh_events")) {
        counter.reads += 1;
        counter.events.emit("read", counter.reads);
      }
    },
  });
  return { db, counter };
};

const waitUntil = async (events: EventEmitter, name: string, predicate: () => boolean): Promise<void> => {
  while (!predicate()) await once(events, name);
};

describe("adapters/kyber/events shared watcher", () => {
  it("runs one poll at a time and stops on an empty result after the last waiter cancels", async () => {
    const pending = await run(Deferred.make<never[]>());
    const started = await run(Deferred.make<void>());
    let polls = 0;
    const watch = new Proxy(sql, {
      apply(_target, _thisArg, [parts]: [TemplateStringsArray]) {
        const query = parts.join("?");
        if (query.includes("kyber.subscribe")) return [{ id: "sub", epoch: "epoch" }];
        if (query.includes("kyber.unsubscribe")) return [];
        polls += 1;
        Effect.runSync(Deferred.succeed(started, undefined));
        return polls === 1 ? run(Deferred.await(pending)) : [{ seq: "1" }];
      },
    });
    const log = eventLog(sql, "idle", watch);
    const first = Effect.runFork(log.subscribe(0).pipe(Stream.runDrain));
    const second = Effect.runFork(log.subscribe(0).pipe(Stream.runDrain));
    await run(Deferred.await(started));
    await run(Fiber.interrupt(first));
    const stopped = run(Fiber.interrupt(second));
    await new Promise<void>((resolve) => setImmediate(resolve));
    await run(Deferred.succeed(pending, []));
    await stopped;
    expect(polls).toBe(1);
  });

  it("shares one Kyber subscription across 16 subscribers and isolates blocking polls from API reads", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const api = instrumentedDb(2);
      const watch = instrumentedDb(2);
      try {
        const log = eventLog(api.db, dir, watch.db);
        await run(log.append(makeEvent(1)));

        const subscribers = Array.from({ length: 16 }, () =>
          run(log.subscribe(1).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000))),
        );
        await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 2);

        // API pool serves concurrent reads without any Kyber traffic on it.
        const replays = await Promise.all(Array.from({ length: 8 }, () => run(log.replay(0))));
        expect(replays.every((r) => r.head === 1 && r.events.length === 1)).toBe(true);
        expect(api.counter.subscribes).toBe(0);
        expect(api.counter.nexts).toBe(0);
        expect(api.counter.unsubscribes).toBe(0);
        expect(watch.counter.subscribes).toBe(1);

        await run(log.append(makeEvent(2)));
        const received = await Promise.all(subscribers);
        for (const items of received) expect(items).toEqual([makeEvent(2)]);
        expect(watch.counter.subscribes).toBe(1);
        expect(watch.counter.unsubscribes).toBe(1);
      } finally {
        await api.db.end().finally(() => watch.db.end());
      }
    }));

  it("serves late joiners immediately and delivers live events to caught-up and late subscribers alike", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const watch = instrumentedDb(2);
      try {
        const log = eventLog(sql, dir, watch.db);
        for (const seq of [1, 2, 3]) await run(log.append(makeEvent(seq)));

        // First subscriber is caught up at seq 3 and parks in kyber.next.
        const caughtUp = run(log.subscribe(3).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 2);

        // Late joiners attach to the active watcher and immediately drain their own durable replay.
        const lateAllDone = Effect.runSync(Deferred.make<void>());
        const latePartialDone = Effect.runSync(Deferred.make<void>());
        const lateAll = run(
          log.subscribe(0).pipe(
            Stream.tap((e) => (e.seq === 3 ? Deferred.succeed(lateAllDone, undefined) : Effect.void)),
            Stream.take(4),
            Stream.runCollect,
            Effect.timeout(5000),
          ),
        );
        const latePartial = run(
          log.subscribe(2).pipe(
            Stream.tap((e) => (e.seq === 3 ? Deferred.succeed(latePartialDone, undefined) : Effect.void)),
            Stream.take(2),
            Stream.runCollect,
            Effect.timeout(5000),
          ),
        );

        await run(Deferred.await(lateAllDone).pipe(Effect.timeout(3000)));
        await run(Deferred.await(latePartialDone).pipe(Effect.timeout(3000)));
        expect(watch.counter.subscribes).toBe(1);

        await run(log.append(makeEvent(4)));
        expect(await caughtUp).toEqual([makeEvent(4)]);
        expect(await lateAll).toEqual([makeEvent(1), makeEvent(2), makeEvent(3), makeEvent(4)]);
        expect(await latePartial).toEqual([makeEvent(3), makeEvent(4)]);
        expect(watch.counter.subscribes).toBe(1);
        expect(watch.counter.unsubscribes).toBe(1);
      } finally {
        await watch.db.end();
      }
    }));

  it("never misses notifications that arrive while another subscriber is still processing a read", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const watch = instrumentedDb(2);
      try {
        const log = eventLog(sql, dir, watch.db);
        await run(log.append(makeEvent(1)));

        const slowPaused = Effect.runSync(Deferred.make<void>());
        const resumeSlow = Effect.runSync(Deferred.make<void>());
        const fastGot2 = Effect.runSync(Deferred.make<void>());

        // Slow subscriber pauses after reading event 1, so it is not in waiters when event 2 commits.
        const slow = run(
          log.subscribe(0).pipe(
            Stream.tap((e) =>
              e.seq === 1
                ? Deferred.succeed(slowPaused, undefined).pipe(Effect.andThen(Deferred.await(resumeSlow)))
                : Effect.void,
            ),
            Stream.take(2),
            Stream.runCollect,
            Effect.timeout(5000),
          ),
        );

        // Fast subscriber finishes event 1, re-enters wait(), and advances the shared version on event 2.
        const fast = run(
          log.subscribe(0).pipe(
            Stream.tap((e) => (e.seq === 2 ? Deferred.succeed(fastGot2, undefined) : Effect.void)),
            Stream.take(2),
            Stream.runCollect,
            Effect.timeout(5000),
          ),
        );

        await run(Deferred.await(slowPaused).pipe(Effect.timeout(3000)));
        await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 2);
        await run(log.append(makeEvent(2)));
        await run(Deferred.await(fastGot2).pipe(Effect.timeout(3000)));

        // Releasing slow must observe version > seen immediately and read event 2 without another write.
        await run(Deferred.succeed(resumeSlow, undefined));
        expect(await fast).toEqual([makeEvent(1), makeEvent(2)]);
        expect(await slow).toEqual([makeEvent(1), makeEvent(2)]);
      } finally {
        await watch.db.end();
      }
    }));

  it("streams more than 1,000 events independently to a lagging reader alongside a caught-up reader", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const watch = instrumentedDb(2);
      try {
        const log = eventLog(sql, dir, watch.db);
        const initial = Array.from({ length: 2001 }, (_, i) => makeEvent(i + 1));
        const rows = initial.map((event) => ({ board: boardKey(dir), seq: event.seq, event: JSON.stringify(event) }));
        await sql`insert into draugh_events ${sql(rows)}`;

        const laggingCaughtUp = Effect.runSync(Deferred.make<void>());
        const caughtUp = run(log.subscribe(2001).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        const lagging = run(
          log.subscribe(0).pipe(
            Stream.tap((e) => (e.seq === 2001 ? Deferred.succeed(laggingCaughtUp, undefined) : Effect.void)),
            Stream.take(2002),
            Stream.runCollect,
            Effect.timeout(5000),
          ),
        );

        await run(Deferred.await(laggingCaughtUp).pipe(Effect.timeout(4000)));
        await run(log.append(makeEvent(2002)));
        expect(await caughtUp).toEqual([makeEvent(2002)]);
        expect(await lagging).toEqual([...initial, makeEvent(2002)]);
        expect(watch.counter.subscribes).toBe(1);
        expect(watch.counter.unsubscribes).toBe(1);
      } finally {
        await watch.db.end();
      }
    }));

  it("keeps the watcher alive on partial cancellation, unsubscribes at zero, and reconnects cleanly", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const watch = instrumentedDb(2);
      try {
        const log = eventLog(sql, dir, watch.db);

        // Cancelling before first pull never opens a Kyber subscription.
        expect(await run(log.subscribe(0).pipe(Stream.take(0), Stream.runCollect))).toEqual([]);
        expect(watch.counter.subscribes).toBe(0);
        expect(watch.counter.unsubscribes).toBe(0);

        // Interrupting the sole idle subscriber removes its waiter and unsubscribes promptly.
        const sole = Effect.runFork(log.subscribe(0).pipe(Stream.runDrain));
        await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 1);
        await run(Fiber.interrupt(sole).pipe(Effect.timeout(3000)));
        expect(watch.counter.subscribes).toBe(1);
        expect(watch.counter.unsubscribes).toBe(1);

        const fiberA = Effect.runFork(log.subscribe(0).pipe(Stream.runDrain));
        const subB = run(log.subscribe(0).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        await waitUntil(watch.counter.events, "next", () => watch.counter.subscribes === 2);
        expect(watch.counter.subscribes).toBe(2);

        // Interrupting one subscriber must not tear down the shared subscription.
        await run(Fiber.interrupt(fiberA));
        expect(watch.counter.unsubscribes).toBe(1);

        await run(log.append(makeEvent(1)));
        expect(await subB).toEqual([makeEvent(1)]);
        expect(watch.counter.unsubscribes).toBe(2);

        // Events written while idle (0 subscribers) are picked up by the next fresh session.
        await run(log.append(makeEvent(2)));
        const subC = run(log.subscribe(1).pipe(Stream.take(2), Stream.runCollect, Effect.timeout(5000)));
        await waitUntil(watch.counter.events, "next", () => watch.counter.subscribes === 3);
        await run(log.append(makeEvent(3)));
        expect(await subC).toEqual([makeEvent(2), makeEvent(3)]);
        expect(watch.counter.subscribes).toBe(3);
        expect(watch.counter.unsubscribes).toBe(3);
      } finally {
        await watch.db.end();
      }
    }));

  it("fails waiting and mid-read subscribers when the watch pool closes and detaches for reconnect", () =>
    withTempBoard(async (dir) => {
      await open(dir);

      // Failure during kyber.subscribe cleans up without crashing.
      const closedWatch = connectWatchDatabase(testUrl());
      await closedWatch.end();
      const deadLog = eventLog(sql, dir, closedWatch);
      const deadExit = await Effect.runPromiseExit(deadLog.subscribe(0).pipe(Stream.take(1), Stream.runCollect));
      expect(Exit.isFailure(deadExit)).toBe(true);

      // Failure mid-poll fails both waiting and mid-read subscribers and detaches the broken session.
      const watch = instrumentedDb(2);
      const log = eventLog(sql, dir, watch.db);
      await run(log.append(makeEvent(1)));

      const paused = Effect.runSync(Deferred.make<void>());
      const resume = Effect.runSync(Deferred.make<void>());
      const waitingExit = Effect.runPromiseExit(log.subscribe(1).pipe(Stream.take(1), Stream.runCollect));
      const midReadExit = Effect.runPromiseExit(
        log.subscribe(0).pipe(
          Stream.tap(() => Deferred.succeed(paused, undefined).pipe(Effect.andThen(Deferred.await(resume)))),
          Stream.take(2),
          Stream.runCollect,
        ),
      );

      await run(Deferred.await(paused).pipe(Effect.timeout(3000)));
      await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 2);
      await watch.db.end({ timeout: 0 });

      expect(Exit.isFailure(await waitingExit)).toBe(true);
      await run(Deferred.succeed(resume, undefined));
      expect(Exit.isFailure(await midReadExit)).toBe(true);

      // Re-attaching creates a fresh session (which also fails on the closed pool, proving detachment).
      const afterDetach = await Effect.runPromiseExit(log.subscribe(1).pipe(Stream.take(1), Stream.runCollect));
      expect(Exit.isFailure(afterDetach)).toBe(true);
    }));

  it("recovers cleanly after a transient watch query error without letting the stale session detach its replacement", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const appName = `draugh-watch-${randomUUID()}`;
      const watch = instrumentedDb(2, appName);
      try {
        const log = eventLog(sql, dir, watch.db);
        await run(log.append(makeEvent(1)));

        const paused = Effect.runSync(Deferred.make<void>());
        const resume = Effect.runSync(Deferred.make<void>());
        const waitingExit = Effect.runPromiseExit(log.subscribe(1).pipe(Stream.take(1), Stream.runCollect));
        const midReadExit = Effect.runPromiseExit(
          log.subscribe(0).pipe(
            Stream.tap(() => Deferred.succeed(paused, undefined).pipe(Effect.andThen(Deferred.await(resume)))),
            Stream.take(2),
            Stream.runCollect,
          ),
        );

        await run(Deferred.await(paused).pipe(Effect.timeout(3000)));
        await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 2);

        // Cancel only the active kyber.next statement on this watch pool (simulating a transient server error).
        await sql`
          select pg_cancel_backend(pid) from pg_stat_activity
          where application_name = ${appName} and state = 'active' and query like '%kyber.next%'`;
        expect(Exit.isFailure(await waitingExit)).toBe(true);

        // A new subscriber reconnects before the stale mid-read subscriber finishes releasing.
        const fresh1 = run(log.subscribe(1).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        await waitUntil(watch.counter.events, "subscribe", () => watch.counter.subscribes === 2);

        // Releasing the stale session must not detach the active replacement session.
        await run(Deferred.succeed(resume, undefined));
        expect(Exit.isFailure(await midReadExit)).toBe(true);

        const fresh2 = run(log.subscribe(1).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        await run(log.append(makeEvent(2)));
        expect(await fresh1).toEqual([makeEvent(2)]);
        expect(await fresh2).toEqual([makeEvent(2)]);
        expect(watch.counter.subscribes).toBe(2);
        expect(watch.counter.unsubscribes).toBe(2);
      } finally {
        await watch.db.end();
      }
    }));

  it("wakes shared subscribers on cross-process writes and wires watchSql through WorkspaceStore", () =>
    withTempBoard(async (dir) => {
      const api = instrumentedDb(2);
      const watch = instrumentedDb(2);
      const remoteDb = await connectDatabase(testUrl());
      const scope = await run(Scope.make());
      try {
        const ws = makeWorkspaceStore({
          sql: api.db,
          watchSql: watch.db,
          boardDir: dir,
          fetchImpl: () => Promise.reject(new Error("offline")),
          allowedWebhookHosts: new Set(),
        });
        const { bus } = await run(Scope.provide(scope)(ws.openBoard(bid("cross-proc"))));
        const sub1 = run(bus.subscribe(0, null).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        const sub2 = run(bus.subscribe(0, null).pipe(Stream.take(1), Stream.runCollect, Effect.timeout(5000)));
        await waitUntil(watch.counter.events, "next", () => watch.counter.nexts >= 1);

        // Simulate a second process writing directly to Postgres for the same board.
        const boardDir = `${dir}/boards/cross-proc`;
        await run(eventLog(remoteDb, boardDir).append(makeEvent(1)));

        expect(await sub1).toEqual([makeEvent(1)]);
        expect(await sub2).toEqual([makeEvent(1)]);
        expect(api.counter.subscribes).toBe(0);
        expect(api.counter.nexts).toBe(0);
        expect(watch.counter.subscribes).toBe(1);
        expect(watch.counter.unsubscribes).toBe(1);
      } finally {
        await run(Scope.close(scope, Exit.void));
        await Promise.allSettled([api.db.end(), watch.db.end(), remoteDb.end()]);
      }
    }));
});
