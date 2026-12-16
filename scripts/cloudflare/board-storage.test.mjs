import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { BoardStorage } from "./board-storage.mjs";

function localStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: { exec: (query, ...values) => {
      const stmt = db.prepare(query);
      return stmt.columns().length ? stmt.all(...values) : (stmt.run(...values), []);
    } },
    transactionSync: (fn) => {
      db.exec("BEGIN");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}

describe("Cloudflare board storage", () => {
  it("persists revisions and rejects stale updates without altering history", () => {
    const storage = localStorage();
    try {
      const board = new BoardStorage(storage);
      assert.equal(board.read(), null);
      assert.deepEqual(board.commit(0, { cards: ["one"] }), { ok: true, seq: 1 });
      assert.deepEqual(board.commit(0, { cards: ["stale"] }), { ok: false, seq: 1 });
      assert.deepEqual(board.commit(1, { cards: ["two"] }), { ok: true, seq: 2 });
      assert.deepEqual(new BoardStorage(storage).read(), { seq: 2, state: { cards: ["two"] } });
      assert.deepEqual(board.history(1), { cards: ["one"] });
      assert.equal(board.history(3), null);
    } finally {
      storage.close();
    }
  });

  it("rolls back the snapshot if writing history fails", () => {
    const storage = localStorage();
    try {
      const board = new BoardStorage(storage);
      board.commit(0, { cards: [] });
      storage.sql.exec("CREATE TRIGGER reject_history BEFORE INSERT ON board_history BEGIN SELECT RAISE(ABORT, 'test'); END");
      assert.throws(() => board.commit(1, { cards: ["lost"] }));
      assert.deepEqual(board.read(), { seq: 1, state: { cards: [] } });
      assert.equal(board.history(2), null);
    } finally {
      storage.close();
    }
  });
});
