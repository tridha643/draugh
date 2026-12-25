import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { PutCardRequest } from "../domain/api.ts";
import { describeError } from "./describe-error.ts";

const SavedRecord = Schema.Struct({
  versions: Schema.Array(Schema.NullOr(Schema.String)),
  sent: Schema.NullOr(
    Schema.Struct({
      base: Schema.NullOr(Schema.String),
      body: Schema.String,
      createdAfterSeq: Schema.NullOr(Schema.Number),
      sender: Schema.String,
      request: PutCardRequest,
    }),
  ),
});
export type SavedRecord = typeof SavedRecord.Type;
export type SentWrite = NonNullable<SavedRecord["sent"]>;

const DesignRows = Schema.Array(Schema.Struct({ page: Schema.String, record: Schema.fromJsonString(SavedRecord) }));

// why: SQLite holds this lock until the process ends, even in a crash, so two syncs can't overwrite each other's records.
const loadRecords = (db: DatabaseSync): Map<string, SavedRecord> => {
  db.exec(`pragma locking_mode = exclusive;
    pragma journal_mode = wal;
    begin exclusive;
    create table if not exists designs (page text primary key, record text not null) strict;
    commit`);
  const saved = Schema.decodeUnknownSync(DesignRows)(db.prepare("select page, record from designs").all());
  return new Map(saved.map(({ page, record }) => [page, record]));
};

const lockRecords = (path: string) => {
  const db = new DatabaseSync(path);
  try {
    return { db, records: loadRecords(db) };
  } catch (err) {
    db.close();
    const hint = "If another design-sync uses this folder, stop it";
    throw new Error(`Can't open ${path}: ${describeError(err)}. ${hint}`, { cause: err });
  }
};

export const openDesignRecords = (path: string) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const { db, records } = lockRecords(path);
  const insert = db.prepare("insert or replace into designs (page, record) values (?, ?)");
  return {
    pages: () => [...records.keys()],
    recordOf: (page: string): SavedRecord => records.get(page) ?? { versions: [null], sent: null },
    save: (page: string, record: SavedRecord): void => {
      insert.run(page, JSON.stringify(record));
      records.set(page, record);
    },
    [Symbol.dispose]: () => db.close(),
  };
};
