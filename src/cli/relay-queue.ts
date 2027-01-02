import type { DatabaseSync } from "node:sqlite";
import { usageError } from "./cli-args.ts";

export const heldCaptures = (db: DatabaseSync) => {
  db.exec("create table if not exists held(folder text,name text,reason text,primary key(folder,name))");
  return db.prepare("select name,reason from held order by name");
};

export const openQueue = (db: DatabaseSync, folder: string, target: string, started: number) => {
  db.exec(`create table if not exists pairing(folder text primary key,target text,since integer);
           create table if not exists destinations(id text primary key, board text);
           create table if not exists captures(id text primary key,target text,delivered integer)`);
  db.prepare(`insert into pairing values(?,?,?) on conflict(folder) do update set
     target=excluded.target,since=excluded.since where target!=excluded.target and since<=excluded.since`).run(
    folder,
    target,
    started,
  );
  const active = db.prepare("select 1 from pairing where folder=? and target=?");
  const claim = db.prepare(`insert or ignore into captures
    select ?,target,0 from pairing where folder=? and target=? and since<=?`);
  const pending = db.prepare("select 1 from captures where id=? and target=? and delivered=0");
  const route = db.prepare("insert or ignore into destinations values(?,?)");
  const matches = db.prepare("select 1 from destinations where id=? and board=?");
  const finish = db.prepare("update captures set delivered=1 where id=?");
  return {
    requireActive() {
      if (!active.get(folder, target)) throw usageError("Held locally. Folder paired with another destination.");
    },
    pending(id: string, createdAtMs: number) {
      claim.run(id, folder, target, createdAtMs);
      return pending.get(id, target) !== undefined;
    },
    route(id: string, board: string) {
      route.run(id, board);
      return matches.get(id, board) !== undefined;
    },
    held(name: string, reason: string | null) {
      if (reason === null) db.prepare("delete from held where folder=? and name=?").run(folder, name);
      else db.prepare("insert or replace into held values(?,?,?)").run(folder, name, reason);
    },
    delivered: (id: string) => finish.run(id),
  };
};
