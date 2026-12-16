import { randomBytes } from "node:crypto";
import { Effect, Schema, Stream } from "effect";
import type { Sql } from "postgres";
import { DeskEvent } from "../../domain/api.ts";
import { boardKey } from "./database.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DeskEvent));
const watch = "select seq from draugh_events where board = $1 order by seq desc limit 1";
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
  const after = async (since: number) => {
    const rows = await sql<
      { event: string }[]
    >`select event from draugh_events where board=${key} and seq>${since} order by seq desc limit 1000`;
    return rows.reverse().map((r) => decodeEvent(r.event));
  };
  return {
    append: (event: DeskEvent) =>
      Effect.promise(async () => {
        await sql`insert into draugh_events(board,seq,event) values(${key},${event.seq},${JSON.stringify(event)}) on conflict do nothing`;
      }),
    replay: (since: number) =>
      Effect.promise(async () => {
        const rows = await sql<
          { event: string }[]
        >`select event from draugh_events where board=${key} order by seq desc limit 1000`;
        const events = rows.reverse().map((row) => decodeEvent(row.event));
        return {
          events: events.filter((e) => e.seq > since),
          head: events.at(-1)?.seq ?? 0,
          floor: (events[0]?.seq ?? 1) - 1,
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
          return Stream.fromIterableEffectRepeat(
            Effect.promise(async () => {
              if (!(await sub.next())) return [];
              const events = await after(seq);
              seq = events.at(-1)?.seq ?? seq;
              return events;
            }),
          );
        }),
      ),
  };
};
