import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres, { type Sql } from "postgres";

export const boardKey = (dir: string): string => createHash("sha256").update(resolve(dir)).digest("hex");

const localUrl = (): string => {
  try {
    return readFileSync(new URL("../../../data/kyber.url", import.meta.url), "utf8").trim();
  } catch {
    throw new Error("Start Postgres with pnpm kyber or set DESK_DATABASE_URL to a Kyber database.");
  }
};

/** Dedicated pool for blocking Kyber `kyber.next` watches so live subscribers never contend with API queries. */
export const connectWatchDatabase = (url: string | undefined): Sql =>
  postgres(url ?? localUrl(), { onnotice: () => {}, connect_timeout: 5 });

export const connectDatabase = async (url: string | undefined): Promise<Sql> => {
  const sql = connectWatchDatabase(url);
  try {
    await sql.begin(async (tx) => {
      await tx`select 'kyber.subscribe'::regproc, 'kyber.next'::regproc`;
      await tx`select pg_advisory_xact_lock(hashtext('draugh.schema.v1'))`;
      await tx`create table if not exists draugh_workspaces (workspace text primary key, registry text not null)`;
      await tx`create table if not exists draugh_boards (
        board text primary key, head text, seq bigint not null, state text not null,
        trace text not null default '[]', trace_hash text not null default md5('[]'), retries text not null default '{}')`;
      await tx`alter table draugh_boards add column if not exists trace_hash text`;
      await tx`update draugh_boards set trace_hash = md5(trace) where trace_hash is null`;
      await tx`alter table draugh_boards alter column trace_hash set default md5('[]'), alter column trace_hash set not null`;
      await tx`create table if not exists draugh_bodies (
        board text references draugh_boards on delete cascade, version text, body bytea not null,
        primary key (board, version))`;
      await tx`create table if not exists draugh_history (
        board text references draugh_boards on delete cascade, sha text, ordinal bigint generated always as identity,
        state text not null, author text, message text not null, at text not null,
        card text, kind text, rev int, version text, primary key(board,sha))`;
      await tx`create index if not exists draugh_activity on draugh_history(board, ordinal desc)`;
      await tx`create index if not exists draugh_revisions on draugh_history(board, card, ordinal desc) where card is not null`;
      await tx`create index if not exists draugh_activity_cover on draugh_history(board, ordinal desc) include (sha, author, message, at) where author is not null`;
      await tx`create index if not exists draugh_revisions_cover on draugh_history(board, card, kind, ordinal desc) include (sha, rev, version, author, message, at) where card is not null and author is not null`;
      await tx`create table if not exists draugh_submissions (
        board text references draugh_boards on delete cascade, author text, token text, fingerprint text not null,
        seq bigint not null, submitted text not null, ids text[] not null, primary key(board,author,token))`;
      await tx`create table if not exists draugh_events (
        board text references draugh_boards on delete cascade, seq bigint, event text not null,
        primary key(board,seq))`;
      await tx`create table if not exists draugh_cursors (
        board text references draugh_boards on delete cascade, instance text, seq bigint not null,
        primary key(board,instance))`;
    });
    return sql;
  } catch (cause) {
    await sql.end();
    throw new Error("Cannot initialize Draugh. Check DESK_DATABASE_URL and the Kyber extension.", { cause });
  }
};
