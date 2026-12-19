import { randomBytes } from "node:crypto";
import { Effect, Schema, Stream } from "effect";
import type { Sql } from "postgres";
import { DeskEvent } from "../../domain/api.ts";
import type { InstanceId } from "../../domain/board.ts";
import { boardKey } from "./database.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DeskEvent));
const watch = "select seq from draugh_events where board = $1 order by seq desc limit 1";
const STREAM_PAGE = 1000;
interface Subscription {
  id: string;
  epoch: string;
}

const changes = async (sql: Sql, key: string) => {
  const channel = randomBytes(6).readUIntBE(0, 6);
  const [sub] = await sql<
    Subscription[]
  >`select id,epoch from kyber.subscribe(${channel},${watch},array[${key}]::text[])`;
  if (!sub) throw new Error("Kyber subscription failed");
  let cursor = "0";
  return {
    next: async () => {
      const rows = await sql<{ seq: string }[]>`select seq from kyber.next(${channel},${cursor},200,${sub.epoch})`;
      const last = rows.at(-1);
      if (last) cursor = last.seq;
      return last !== undefined;
    },
    close: async () => {
      await sql`select kyber.unsubscribe(${sub.id})`;
    },
  };
};

/** Kyber signals a changed head. Drain durable rows in board sequence order even if several edits coalesced. */
export const eventLog = (sql: Sql, dir: string) => {
  const key = boardKey(dir);
  const reviews = async (since: number) => {
    // Read the page and its high-water mark in one database snapshot.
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
    cursors: Effect.promise(async () => {
      const rows = await sql<
        { instance: string; seq: string }[]
      >`select instance,seq from draugh_cursors where board=${key} order by seq`;
      return rows.map((row) => [row.instance, Number(row.seq)] as const);
    }),
    /** Another process may share the board, so a save touches one agent and never moves its cursor back. */
    saveCursor: async (instance: InstanceId, seq: number) => {
      await sql`insert into draugh_cursors(board,instance,seq) values(${key},${instance},${seq})
        on conflict(board,instance) do update set seq=greatest(draugh_cursors.seq,excluded.seq)`;
    },
    append: (event: DeskEvent) =>
      Effect.promise(async () => {
        await sql`insert into draugh_events(board,seq,event) values(${key},${event.seq},${JSON.stringify(event)}) on conflict do nothing`;
      }),
    replay: (since: number, mode?: "reviews") =>
      Effect.promise(async () => {
        if (mode === "reviews") return reviews(since);
        // The cursor filters payloads only. Even a caught-up reader needs the full window's bounds.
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
          const sub = yield* Effect.acquireRelease(
            Effect.promise(() => changes(sql, key)),
            (s) => Effect.promise(s.close),
          );
          let seq = since;
          let behind = false;
          return Stream.fromIterableEffectRepeat(
            Effect.promise(async () => {
              if (!behind && !(await sub.next())) return [];
              const events = await after(seq);
              behind = events.length === STREAM_PAGE;
              seq = events.at(-1)?.seq ?? seq;
              return events;
            }),
          );
        }),
      ),
  };
};
