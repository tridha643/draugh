import { EventEmitter, once } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { Effect, Exit, Scope, Stream } from "effect";
import { expect, it, vi } from "vitest";
import { agent, human, input, open, run, sql, withTempBoard } from "../../../test/board-store.ts";
import { commitAndPublish } from "../../control/feedback.ts";
import { cid, humanCaller, iid, makeFakeEventBus, makeEvent } from "../../../test/fakes.ts";
import { baseVersionOf } from "../../domain/board-ids.ts";
import type { EventBusShape } from "../../ports/events.ts";
import { makeEventBus } from "../events/bus.ts";
import { boardKey, connectDatabase } from "./database.ts";
import { eventLog } from "./events.ts";
import { makeBoardStore } from "./store.ts";

const legacy = (dir: string) => {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        dir,
        "-c",
        "user.name=desk",
        "-c",
        "user.email=desk@localhost",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  git("init", "-q");
  mkdirSync(join(dir, "cards"));
  const { author, idempotencyKey, placement: _placement, ...payload } = input();
  const commit = (content: string, rev: number) => {
    const card = {
      id: payload.id,
      kind: payload.kind,
      title: payload.title,
      rev,
      seq: rev,
      baseVersion: baseVersionOf(content),
      author,
      frame: { x: 0, y: 0, w: 300, h: 320, zIndex: 0, heightMode: "auto" },
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const board = { cards: [card], seq: rev, palette: "peach", marks: [], edges: [], markCounter: 4 };
    writeFileSync(join(dir, "board.json"), JSON.stringify(board));
    writeFileSync(join(dir, "cards/welcome.html"), content);
    git("add", "board.json", "cards");
    git(
      "commit",
      "-qm",
      `revision ${rev}\n\nDesk-Card: welcome\nDesk-Rev: ${rev}\nDesk-Base-Version: ${card.baseVersion}`,
      `--author=${agent} <${agent}>`,
    );
    return { card, board, sha: git("rev-parse", "HEAD") };
  };
  const first = commit(payload.content, 1);
  const last = commit("🌎\n", 2);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(["commit", payload]))
    .digest("hex");
  writeFileSync(
    join(dir, "idempotency.json"),
    JSON.stringify({ [`${author}\0${idempotencyKey}`]: { fingerprint, card: first.card, sha: first.sha } }),
  );
  writeFileSync(join(dir, "events.ndjson"), JSON.stringify(makeEvent(1)) + "\n" + JSON.stringify(makeEvent(2)) + "\n");
  writeFileSync(join(dir, "board.json"), JSON.stringify({ ...last.board, markCounter: 7, seq: 3 }));
  return { first, last, git };
};

it("imports a Git board once, keeps historical links, replays old requests and continues without Git", () =>
  withTempBoard(async (dir) => {
    const { first, last, git } = legacy(dir);
    const retries = JSON.parse(readFileSync(join(dir, "idempotency.json"), "utf8"));
    retries[`${agent}\0legacy-undo`] = {
      card: first.card,
      sha: first.sha,
      fingerprint: createHash("sha256")
        .update(JSON.stringify(["revert", first.card.id, first.sha]))
        .digest("hex"),
    };
    writeFileSync(join(dir, "idempotency.json"), JSON.stringify(retries));
    const store = await open(dir);
    expect(await run(store.snapshot())).toMatchObject({
      head: last.sha,
      seq: 3,
      palette: "peach",
      cards: [{ content: "🌎\n" }],
    });
    expect((await run(store.history(cid("welcome"), 10)))?.map((r) => r.sha)).toEqual([last.sha, first.sha]);
    expect(await run(store.commitCard(input()))).toEqual({ ...first.card, content: input().content });
    expect((await run(eventLog(sql, dir).replay(1))).events).toEqual([makeEvent(2)]);
    expect(git("rev-parse", "HEAD")).toBe(last.sha);
    expect(
      await run(
        store.revertCard({ cardId: first.card.id, targetSha: first.sha, author: agent, idempotencyKey: "legacy-undo" }),
      ),
    ).toMatchObject({ seq: 1, rev: 1 });
    renameSync(join(dir, ".git"), join(dir, "archive"));
    mkdirSync(join(dir, ".git"));
    const reopened = await open(dir);
    expect(await run(reopened.nextMarkId())).toBe("m8");
    expect(await run(reopened.contentAt(cid("welcome"), first.sha.slice(0, 7)))).toBe(input().content);
    expect(await run(reopened.restoreBoard(first.sha, human))).toMatchObject({ seq: 4, restoredFrom: first.sha });
    expect(
      await run(
        store.revertCard({ targetSha: last.sha, cardId: cid("welcome"), author: agent, idempotencyKey: "undo" }),
      ),
    ).toMatchObject({ seq: 5, rev: 4, content: "🌎\n" });
    expect(JSON.parse(readFileSync(join(dir, "board.json"), "utf8")).seq).toBe(3);
  }));

it("imports saved posts as JSON without changing their bodies or breaking other cards", () =>
  withTempBoard(async (dir) => {
    const { git, last } = legacy(dir);
    const content = '{"text":"saved"}';
    const post = { ...last.card, id: "saved", kind: "x-post", baseVersion: baseVersionOf(content) };
    writeFileSync(join(dir, "board.json"), JSON.stringify({ ...last.board, cards: [last.card, post] }));
    writeFileSync(join(dir, "cards/saved.x.json"), content);
    git("add", "board.json", "cards");
    git("commit", "-qm", "saved", `--author=${agent} <${agent}>`);
    const store = await open(dir);
    expect((await run(store.snapshot())).cards).toMatchObject([
      { id: "welcome", kind: "html" },
      { id: "saved", kind: "json", content },
    ]);
    expect(await run(store.contentAt(cid("saved"), git("rev-parse", "HEAD")))).toBe(content);
  }));

it("keeps saved JSON bodies and their revision history readable after retiring a card kind", () =>
  withTempBoard(async (dir) => {
    const key = boardKey(dir);
    const content = '{"text":"saved"}';
    const { id } = await run((await open(dir)).commitCard(input({ kind: "json", content })));
    await sql`update draugh_cards set data=jsonb_set(data::jsonb, '{kind}', '"x-post"')::text where board=${key}`;
    await sql`update draugh_history set kind='x-post', state=jsonb_set(state::jsonb, '{cards,0,kind}', '"x-post"')::text where board=${key}`;
    const store = await open(dir);
    expect(await run(store.getCard(id))).toMatchObject({ kind: "json", content });
    const history = await run(store.history(id, 10));
    expect(history).toHaveLength(1);
    expect(await run(store.contentAt(id, history![0]!.sha))).toBe(content);
  }));

it("accepts just one competing rename of an imported card and replays its version", () =>
  withTempBoard(async (dir) => {
    const { last } = legacy(dir);
    const one = await open(dir);
    const two = await open(dir);
    const { id, baseVersion } = last.card;
    const rename = (title: string) => input({ title, content: "🌎\n", baseVersion, idempotencyKey: title });
    const results = await Promise.allSettled([run(one.commitCard(rename("A"))), run(two.commitCard(rename("B")))]);
    const reopened = await open(dir);
    const winner = (await run(reopened.getCard(id)))!;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
      _tag: "ConflictError",
      currentBaseVersion: winner.baseVersion,
    });
    expect(winner.baseVersion).not.toBe(baseVersion);
    expect(winner).toMatchObject({ content: "🌎\n", rev: 3, seq: 4 });
    expect(await run(reopened.commitCard(rename(winner.title)))).toEqual(winner);
    expect((await run(reopened.snapshotMeta!())).cards[0]?.baseVersion).toBe(winner.baseVersion);
    const history = (await run(reopened.history(id, 2)))!;
    expect(history.map((r) => r.baseVersion)).toEqual([winner.baseVersion, baseVersion]);
    expect(await run(reopened.contentAt(id, history[0]!.sha))).toBe(winner.content);
    expect(await sql`select version from draugh_bodies where board=${boardKey(dir)}`).toHaveLength(2);
  }));

it("loads multiple bodies per historical snapshot and aborts on a missing Git object", () =>
  withTempBoard(async (dir) => {
    const { git, last } = legacy(dir);
    const other = { ...last.card, id: "other", baseVersion: baseVersionOf("other") };
    const third = { ...last.card, id: "third", baseVersion: baseVersionOf("third") };
    const revision = { ...last.board, cards: [last.card, other, third], seq: 4 };
    writeFileSync(join(dir, "board.json"), JSON.stringify(revision));
    writeFileSync(join(dir, "cards", "other.html"), "other");
    git("add", "board.json", "cards");
    git("commit", "-qm", "incomplete", `--author=${agent} <${agent}>`);
    await expect(open(dir)).rejects.toMatchObject({ cause: { message: "Incomplete Git blob batch" } });
    writeFileSync(join(dir, "cards", "third.html"), "third");
    git("add", "cards");
    git("commit", "--amend", "--no-edit", "-q");
    let inserts = 0;
    const db = postgres(process.env["DRAUGH_TEST_DATABASE_URL"]!, {
      debug: (_, query) => {
        if (query.includes("insert into draugh_bodies")) inserts++;
      },
    });
    try {
      const store = await run(makeBoardStore(db, dir));
      expect((await run(store.snapshot())).cards.map((c) => c.content)).toEqual(["🌎\n", "other", "third"]);
      expect(inserts).toBe(7);
    } finally {
      await db.end();
    }
  }));

it("imports empty repositories and rejects symlinked Git metadata", () =>
  withTempBoard((outside) =>
    withTempBoard(async (dir) => {
      execFileSync("git", ["-C", outside, "init", "-q"]);
      expect(await run((await open(outside)).snapshot())).toMatchObject({ head: null, seq: 0 });
      symlinkSync(join(outside, ".git"), join(dir, ".git"));
      await expect(open(dir)).rejects.toMatchObject({ cause: { message: "Invalid legacy Git directory" } });
    }),
  ));

it("does not infer a card revision from a layout commit or silently reset a missing working tree", () =>
  withTempBoard(async (dir) => {
    const { git, last } = legacy(dir);
    git("add", "board.json");
    git("commit", "-qm", "move\n\nDesk-Card: welcome", `--author=${agent} <${agent}>`);
    renameSync(join(dir, "board.json"), join(dir, "missing"));
    await expect(open(dir)).rejects.toMatchObject({ _tag: "InternalError" });
    renameSync(join(dir, "missing"), join(dir, "board.json"));
    const trace = join(dir, "git.trace");
    vi.stubEnv("GIT_TRACE", trace);
    try {
      const store = await open(dir);
      expect(await run(store.boardHistory(5))).toHaveLength(3);
      expect(await run(store.history(last.card.id, 5))).toHaveLength(2);
      expect(readFileSync(trace, "utf8").match(/git cat-file --batch/g)).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  }));

it("rolls back an incomplete import and retries from the intact source", () =>
  withTempBoard(async (dir) => {
    const { last } = legacy(dir);
    writeFileSync(join(dir, "cards/welcome.html"), "bad");
    await expect(open(dir)).rejects.toMatchObject({ _tag: "InternalError" });
    expect(await sql`select sha from draugh_history where board=${boardKey(dir)}`).toHaveLength(0);
    writeFileSync(join(dir, "cards/welcome.html"), "🌎\n");
    expect((await run((await open(dir)).snapshot())).head).toBe(last.sha);
  }));

it("loads only new bodies across independent writes and saves replay data with the board", () =>
  withTempBoard(async (dir) => {
    const writer = await open(dir);
    const reads: string[] = [];
    let bodyQueries = 0;
    let updates = 0;
    const db = postgres(process.env["DRAUGH_TEST_DATABASE_URL"]!, {
      debug: (_, query) => {
        if (query.includes("update draugh_boards")) updates++;
        if (query.includes("from draugh_bodies")) bodyQueries++;
      },
      transform: {
        row: (row) => {
          if ("body" in row) reads.push(row.version);
          return row;
        },
      },
    });
    try {
      const reader = await run(makeBoardStore(db, dir));
      const first = await run(reader.commitCard(input()));
      expect(updates).toBe(1);
      expect(await run(writer.commitCard(input()))).toEqual(first);
      expect((await run(reader.snapshot())).cards).toEqual([first]);
      const moved = await run(writer.placeCard(first.id, { x: 90 }, human));
      expect((await run(reader.snapshot())).cards).toEqual([{ ...moved, content: first.content }]);
      const copy = await run(writer.commitCard(input({ id: cid("copy"), idempotencyKey: "copy" })));
      const edited = await run(
        writer.commitCard(input({ baseVersion: first.baseVersion, content: "edited", idempotencyKey: "edit" })),
      );
      expect((await run(reader.snapshot())).cards).toEqual([copy, edited]);
      const renamed = await run(
        writer.commitCard(
          input({ baseVersion: edited.baseVersion, content: "edited", title: "New", idempotencyKey: "rename" }),
        ),
      );
      expect((await run(reader.snapshot())).cards).toEqual([copy, renamed]);
      expect(reads).toEqual([first.baseVersion, baseVersionOf(edited.content)]);
      expect(bodyQueries).toBe(2);
    } finally {
      await db.end();
    }
  }));

it("keeps the last 1,000 events across sequence gaps and returns only unread payloads", () =>
  withTempBoard(async (dir) => {
    await open(dir);
    const board = boardKey(dir);
    const rows = Array.from({ length: 1001 }, (_, i) => {
      const seq = (i + 1) * 2;
      return { board, seq, event: JSON.stringify(makeEvent(seq)) };
    });
    await sql`insert into draugh_events ${sql(rows)}`;
    const payloads: string[] = [];
    const db = postgres(process.env["DRAUGH_TEST_DATABASE_URL"]!, {
      transform: {
        row: (row) => {
          if ("event" in row && row.event !== null) payloads.push(row.event);
          return row;
        },
      },
    });
    try {
      const log = eventLog(db, dir);
      const bounds = { floor: 3, head: 2002 };
      expect(await run(log.replay(Number.MAX_SAFE_INTEGER))).toEqual({ ...bounds, events: [] });
      expect(await run(log.replay(2000))).toEqual({ ...bounds, events: [makeEvent(2002)] });
      expect(payloads).toEqual([JSON.stringify(makeEvent(2002))]);
      expect(await run(log.replay(0))).toEqual({
        ...bounds,
        events: rows.slice(1).map(({ seq }) => makeEvent(seq)),
      });
    } finally {
      await db.end();
    }
  }));

it("keeps every agent's feedback cursor when two processes save them on one board", () =>
  withTempBoard(async (dir) => {
    await open(dir);
    writeFileSync(join(dir, "cursors.json"), JSON.stringify({ [agent]: 4, "pi@mac": 6 }));
    const openBus = async () => {
      const scope = Effect.runSync(Scope.make());
      const bus = await run(makeEventBus({ eventLog: eventLog(sql, dir), boardDir: dir }).pipe(Scope.provide(scope)));
      return { ...bus, close: () => run(Scope.close(scope, Exit.void)) };
    };
    const cursorsOf = (bus: EventBusShape) =>
      Promise.all([agent, human, iid("pi@mac")].map((instance) => run(bus.feedbackCursor(instance))));
    const server = await openBus();
    const cli = await openBus();
    expect(await cursorsOf(server)).toEqual([4, 0, 6]);
    await run(server.advanceFeedbackCursor(agent, 9));
    await run(cli.advanceFeedbackCursor(human, 7));
    await run(cli.advanceFeedbackCursor(agent, 5));
    await server.close();
    await cli.close();
    const restarted = await openBus();
    expect(await cursorsOf(restarted)).toEqual([9, 7, 6]);
    await restarted.close();
  }));

it("streams every missed event to a reader more than 1,000 behind", () =>
  withTempBoard(async (dir) => {
    await open(dir);
    const missed = Array.from({ length: 2001 }, (_, i) => makeEvent(i + 2));
    const rows = missed.map((event) => ({ board: boardKey(dir), seq: event.seq, event: JSON.stringify(event) }));
    await sql`insert into draugh_events ${sql(rows)}`;
    const feed = eventLog(sql, dir).subscribe(1);
    expect(await run(feed.pipe(Stream.take(2001), Stream.runCollect, Effect.timeout(4000)))).toEqual(missed);
  }));

it("does not re-read the event table during idle Kyber waits", () =>
  withTempBoard(async (dir) => {
    await open(dir);
    const log = eventLog(sql, dir);
    await run(log.append(makeEvent(1)));
    const reads: number[] = [];
    const signals: number[] = [];
    const idle = new EventEmitter();
    let waits = 0;
    const db = postgres(process.env["DRAUGH_TEST_DATABASE_URL"]!, {
      debug: (_, query) => {
        if (query.includes("select event from draugh_events")) reads.push(waits);
        if (query.includes("kyber.next") && ++waits === 3) idle.emit("waiting");
      },
      transform: {
        row: (row) => {
          if ("seq" in row) signals.push(waits);
          return row;
        },
      },
    });
    try {
      const feed = eventLog(db, dir);
      const waiting = run(feed.subscribe(0).pipe(Stream.take(2), Stream.runCollect, Effect.timeout(5000)));
      await Promise.race([once(idle, "waiting"), waiting]);
      await run(log.append(makeEvent(2)));
      expect(await waiting).toEqual([makeEvent(1), makeEvent(2)]);
      expect(reads).toEqual([...new Set(signals)]);
    } finally {
      await db.end();
    }
  }));

it("reads trace without a row lock and locks when appending", () =>
  withTempBoard(async (dir) => {
    const statements: string[] = [];
    const db = postgres(process.env["DRAUGH_TEST_DATABASE_URL"]!, {
      debug: (_, query) => {
        if (query.includes("select trace")) statements.push(query.trim());
      },
    });
    try {
      const store = await run(makeBoardStore(db, dir));
      await run(store.readTrace());
      await run(store.updateTrace(() => [{ kind: "prompt", title: "update" }]));
      expect(statements).toHaveLength(2);
      expect(statements[0]).not.toContain("for update");
      expect(statements[1]).toContain("for update");
    } finally {
      await db.end();
    }
  }));

it("rolls the entire revision back when its durable event cannot commit", () =>
  withTempBoard(async (dir) => {
    const store = await open(dir);
    const bus = makeFakeEventBus();
    const write = commitAndPublish(store.commitCard, [input()], "card.written", humanCaller, (card) => ({
      seq: card.seq,
      cardId: card.id,
      markId: null,
    })).pipe(Effect.provide(bus.layer));
    const key = boardKey(dir);
    await sql`insert into draugh_events(board,seq,event) values(${key},1,${JSON.stringify(makeEvent(1))})`;
    await expect(run(write)).rejects.toMatchObject({ _tag: "InternalError" });
    expect(bus.log).toEqual([]);
    expect(await run(store.snapshot())).toMatchObject({ seq: 0, cards: [] });
    expect(await run(store.boardHistory(1))).toEqual([]);
    await sql`delete from draugh_events where board=${key}`;
    await run(write);
    expect(bus.log).toHaveLength(1);
    expect((await run(eventLog(sql, dir).replay(0))).events).toEqual(bus.log);
  }));

it("serializes competing versions across clients and streams only committed events from this board", () =>
  withTempBoard(async (dir) => {
    const one = await open(dir);
    const db = await connectDatabase(process.env["DRAUGH_TEST_DATABASE_URL"]);
    try {
      const two = await run(makeBoardStore(db, dir));
      const created = await run(one.commitCard(input()));
      const compete = (content: string) =>
        input({ content, baseVersion: created.baseVersion, idempotencyKey: content });
      const writes = await Promise.allSettled([run(one.commitCard(compete("a"))), run(two.commitCard(compete("b")))]);
      expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(writes.find((r) => r.status === "rejected")?.reason).toMatchObject({ _tag: "ConflictError" });
      expect(await run(one.snapshot())).toEqual(await run(two.snapshot()));
      const append = (seq: number) => one.setPalette("peach", human, () => makeEvent(seq));
      const remote = eventLog(db, dir);
      expect(await run(remote.replay(0))).toEqual({ events: [], head: 0, floor: 0 });
      await run(append(3));
      const events = await run(
        remote.subscribe(0).pipe(
          Stream.tap((e) => (e.seq === 3 ? append(4) : Effect.void)),
          Stream.take(2),
          Stream.runCollect,
          Effect.timeout(3000),
        ),
      );
      expect(events).toEqual([makeEvent(3), makeEvent(4)]);
      await run(append(5));
      expect(await run(remote.replay(5))).toEqual({ head: 5, floor: 2, events: [] });
      expect(await run(remote.replay(4))).toEqual({ head: 5, floor: 2, events: [makeEvent(5)] });
      expect(await run(remote.replay(3))).toEqual({ head: 5, floor: 2, events: [makeEvent(4), makeEvent(5)] });
    } finally {
      await db.end();
    }
  }));

it("maintains draugh_boards.trace_hash and covering indexes on draugh_history", () =>
  withTempBoard(async (dir) => {
    const store = await open(dir);
    const key = boardKey(dir);
    const [initial] = await sql<{ trace_hash: string }[]>`select trace_hash from draugh_boards where board=${key}`;
    expect(initial?.trace_hash).toBe(createHash("md5").update("[]").digest("hex"));

    const steps = [{ kind: "prompt" as const, title: "indexed trace step" }];
    await run(store.updateTrace(() => steps));
    const [updated] = await sql<{ trace_hash: string }[]>`select trace_hash from draugh_boards where board=${key}`;
    expect(updated?.trace_hash).toBe(createHash("md5").update(JSON.stringify(steps)).digest("hex"));

    const firstRead = await run(store.readTrace());
    const secondRead = await run(store.readTrace());
    expect(secondRead).toBe(firstRead);

    const indexes = await sql<{ indexname: string }[]>`
      select indexname from pg_indexes where tablename = 'draugh_history' order by indexname`;
    const names = indexes.map((r) => r.indexname);
    expect(names).toContain("draugh_activity_cover");
    expect(names).toContain("draugh_revisions_cover");
    expect(names).toContain("draugh_history_keyframes");
  }));

it("indexes only changed Cards from old restore snapshots and advances past reused revision numbers", () =>
  withTempBoard(async (dir) => {
    const schema = "legacy_" + boardKey(dir).slice(0, 16);
    const url = new URL(process.env["DRAUGH_TEST_DATABASE_URL"]!);
    url.searchParams.set("search_path", schema);
    await sql`create schema ${sql(schema)}`;
    try {
      const db = await connectDatabase(url.toString());
      const id = cid("welcome");
      const same = cid("same");
      let restored: string;
      try {
        const store = await run(makeBoardStore(db, dir));
        await run(store.commitCard(input()));
        await run(store.commitCard(input({ id: same, idempotencyKey: "same" })));
        const target = (await run(store.snapshot())).head!;
        await run(store.deleteCard(id, human));
        restored = (await run(store.restoreBoard(target, human)))!.sha;
        await run(store.deleteCard(id, human));
        await run(store.commitCard(input({ idempotencyKey: "recreated" })));
        await db`drop view draugh_card_revisions`;
        await db`drop table draugh_restored_cards`;
        await db`update draugh_history set rev=1 where card=${id} and rev=3`;
        await db`update draugh_cards set data=jsonb_set(data::jsonb, '{rev}', '1')::text where id=${id}`;
      } finally {
        await db.end();
      }
      const upgraded = await connectDatabase(url.toString());
      try {
        const store = await run(makeBoardStore(upgraded, dir));
        expect(await run(store.history(same, 5))).toMatchObject([{ rev: 1 }]);
        expect(await run(store.history(id, 5))).toMatchObject([{ rev: 1 }, { rev: 2, sha: restored }, { rev: 1 }]);
        const baseVersion = (await run(store.getCard(id)))!.baseVersion;
        expect(await run(store.commitCard(input({ baseVersion, idempotencyKey: "edit" })))).toMatchObject({ rev: 3 });
      } finally {
        await upgraded.end();
      }
    } finally {
      await sql`drop schema ${sql(schema)} cascade`;
    }
  }));

it("reconnects while a history reader holds its table lock", async () => {
  const url = new URL(process.env["DRAUGH_TEST_DATABASE_URL"] ?? "");
  url.searchParams.set("lock_timeout", "1000");
  await sql.begin(async (tx) => {
    await tx`select 1 from draugh_history limit 1`;
    const db = await connectDatabase(url.toString());
    await db.end();
  });
});

it("upgrades legacy monolithic draugh_boards rows into normalized tables and preserves retries and history", () =>
  withTempBoard(async (dir) => {
    const key = boardKey(dir);
    const content = "<main>legacy-v1</main>";
    const version = baseVersionOf(content);
    const card = {
      id: cid("welcome"),
      kind: "html" as const,
      title: "Legacy",
      frame: { x: 10, y: 20, w: 640, h: 400, zIndex: 0, heightMode: "auto" as const },
      baseVersion: version,
      rev: 1,
      seq: 1,
      author: agent,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const other = { ...card, id: cid("child"), seq: 2 };
    const edge = { from: card.id, to: other.id };
    const mark = {
      id: "m1" as const,
      idempotencyKey: "mk-1",
      seq: 3,
      author: human,
      status: "open" as const,
      text: "legacy mark",
      target: { cardId: card.id, x: 10, y: 20, w: 100, h: 50 },
      anchor: { x: 50, y: 60 },
      strokes: [],
      shapes: [],
      replies: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      submittedAt: "2026-01-01T00:05:00.000Z",
      resolvedAt: null,
    };
    const shape = { id: "s1", kind: "text" as const, seed: 1, x: 5, y: 6, text: "hi", size: 16 };
    const frame = { id: "f1", name: "Group", x: 0, y: 0, w: 200, h: 100 };
    const primitive = { id: "p1", kind: "rect" as const, x: 0, y: 0, w: 40, h: 20, color: "#2f3cff", author: agent };
    const legacyBoard = {
      seq: 4,
      palette: "peach" as const,
      markCounter: 5,
      cards: [card, other],
      edges: [edge],
      marks: [mark],
      canvasShapes: [shape],
      canvasFrames: [frame],
      agentPrimitives: [primitive],
    };
    const reqInput = input({ content, title: "Legacy" });
    const { author: _a, idempotencyKey: _k, placement: _p, ...payload } = reqInput;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(["commit", payload]))
      .digest("hex");
    const sha = "a".repeat(40);
    const legacyRetries = {
      [`${agent}\u0000${reqInput.idempotencyKey}`]: { fingerprint, sha, card },
      invalidSlotWithoutSeparator: { fingerprint: "ignored", sha, card },
    };

    await sql`
      insert into draugh_boards(board, head, seq, state, retries, normalized)
      values (${key}, ${sha}, 4, ${JSON.stringify(legacyBoard)}, ${JSON.stringify(legacyRetries)}, false)`;
    await sql`insert into draugh_bodies(board, version, body) values (${key}, ${version}, ${Buffer.from(content)})`;
    await sql`
      insert into draugh_history(board, sha, is_keyframe, state, author, message, at, card, kind, rev, version)
      values (${key}, ${sha}, true, ${JSON.stringify(legacyBoard)}, ${agent}, 'legacy seed', '2026-01-01T00:00:00.000Z', 'welcome', 'html', 1, ${version})`;

    const upgraded = await connectDatabase(process.env["DRAUGH_TEST_DATABASE_URL"]);
    try {
      const [header] = await upgraded<
        { normalized: boolean; state: string; retries: string; palette: string; mark_counter: number }[]
      >`select normalized, state, retries, palette, mark_counter from draugh_boards where board=${key}`;
      expect(header).toEqual({ normalized: true, state: "", retries: "{}", palette: "peach", mark_counter: 5 });

      const store = await run(makeBoardStore(upgraded, dir));
      const snap = await run(store.snapshot());
      expect(snap).toMatchObject({
        head: sha,
        seq: 4,
        palette: "peach",
        edges: [edge],
        canvasShapes: [shape],
        canvasFrames: [frame],
        agentPrimitives: [primitive],
      });
      expect(snap.cards.map((c) => c.id)).toEqual(["welcome", "child"]);
      expect(snap.marks).toEqual([mark]);

      expect(await run(store.commitCard(reqInput))).toEqual({ ...card, content });
      expect(await run(Effect.flip(store.commitCard({ ...reqInput, content: "<main>other</main>" })))).toMatchObject({
        _tag: "ConflictError",
        currentBaseVersion: version,
      });

      await run(store.setPalette("light", human));
      await run(store.setPalette("night", human));
      const hist = await upgraded<{ is_keyframe: boolean; state: string | null; delta: string | null }[]>`
        select is_keyframe, state, delta from draugh_history where board=${key} order by ordinal asc`;
      expect(hist.map((h) => [h.is_keyframe, h.state !== null, h.delta !== null])).toEqual([
        [true, true, false],
        [true, true, false],
        [false, false, true],
      ]);

      const again = await connectDatabase(process.env["DRAUGH_TEST_DATABASE_URL"]);
      try {
        expect((await run((await run(makeBoardStore(again, dir))).snapshot())).seq).toBe(6);
      } finally {
        await again.end();
      }
    } finally {
      await upgraded.end();
    }
  }));
