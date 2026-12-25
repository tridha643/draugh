import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { afterAll, expect, it } from "vitest";
import { connectDatabase } from "../../src/adapters/kyber/database.ts";
import { BoardStoreLayer } from "../../src/adapters/kyber/store.ts";
import { createDeskHttpServer } from "../../src/adapters/http/server.ts";
import { makeAuthHandlers } from "../../src/control/handlers.ts";
import { iid, makeFakeAuthStore, makeFakeCapture, makeFakeEventBus, makeFakeWorkspaceStore, runWorkspace } from "../../test/fakes.ts";
import { arb, array, forAll, oneOf } from "../../test/prop.ts";
import { createWorkspaceStorage } from "./board-storage.mjs";
import { createWorkspaceRouter } from "./router.mjs";

const sql = await connectDatabase(process.env.DRAUGH_TEST_DATABASE_URL);
afterAll(() => sql.end());

const json = (method, path, body, headers = {}) => [
  path,
  { method, headers: { "content-type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }) },
];

async function mainServer() {
  const dir = mkdtempSync(join(tmpdir(), "draugh-parity-"));
  const layer = Layer.mergeAll(
    BoardStoreLayer(sql, dir),
    makeFakeCapture().layer,
    makeFakeEventBus().layer,
    makeFakeAuthStore(new Map([["127.0.0.1", iid("tri@mac")]])).layer,
    makeFakeWorkspaceStore().layer,
  );
  const built = await Effect.runPromise(Effect.scoped(Layer.build(layer)));
  const ports = Layer.succeedContext(built);
  const { workspace } = runWorkspace(ports);
  const { server } = createDeskHttpServer({
    workspace,
    auth: Effect.runSync(Effect.provide(makeAuthHandlers, ports)),
    tailnetOnly: true,
    sandboxOrigin: "http://127.0.0.1:4243",
    heartbeatMs: 1000,
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    send: (path, init) => fetch(base + path, init),
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function worker() {
  const db = new DatabaseSync(":memory:");
  const store = createWorkspaceStorage({
    sql: {
      exec(query, ...values) {
        const stmt = db.prepare(query);
        return stmt.columns().length ? stmt.all(...values) : (stmt.run(...values), []);
      },
    },
    transactionSync(fn) {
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
  });
  const router = createWorkspaceRouter({ store, assets: {}, env: { DRAUGH_OWNER_TOKEN: "owner" } });
  return {
    send: (path, init = {}) => router(new Request(`https://worker.test${path}`, { ...init, headers: { ...init.headers, authorization: "Bearer owner" } })),
    close: async () => db.close(),
  };
}

const NO_HASH = "0".repeat(64);
const putCard = ({ id, step }, body, key = `k${step}`) =>
  json("PUT", `/v1/cards/${id}`, { kind: "md", content: `v${step}`, ...body }, { "idempotency-key": key });
const postMark = ({ step }, target) => json("POST", "/v1/marks", { text: `m${step}`, anchor: { x: step, y: 0 }, ...target });

const REQUESTS = {
  create: (c) => putCard(c, { title: `T${c.step}`, baseVersion: null }),
  write: (c) => putCard(c, { baseVersion: c.base }),
  retitle: (c) => putCard(c, { title: `T${c.step}`, baseVersion: c.base }),
  wire: (c) => putCard(c, { baseVersion: c.base, edges: [{ from: c.to, to: c.id }] }),
  stale: (c) => putCard(c, { baseVersion: `sha256:${NO_HASH}` }),
  reuse: (c) => putCard(c, { content: "same", baseVersion: c.base }, "shared"),
  place: ({ id, step }) => json("PATCH", `/v1/cards/${id}/frame`, { x: step * 10, y: 5, w: 300, h: 200 }),
  delete: ({ id }) => json("DELETE", `/v1/cards/${id}`),
  fork: ({ id, step }) => json("POST", `/v1/cards/${id}/fork`, { id: `${id}-f${step}`, idempotencyKey: `k${step}` }),
  connect: ({ id, to }) => json("POST", "/v1/edges", { from: id, to }),
  disconnect: ({ id, to }) => json("DELETE", "/v1/edges", { from: id, to }),
  revert: ({ id, step, oldest }) => json("POST", "/v1/cards/revert", { cardId: id, targetSha: oldest, idempotencyKey: `k${step}` }),
  mark: (c) => postMark(c),
  pin: (c) => postMark(c, { target: { cardId: c.id, x: 0, y: 0, w: 10, h: 10 } }),
  resolve: ({ mark }) => json("POST", `/v1/marks/${mark}/resolve`, {}),
  edit: ({ mark, step }) => json("PATCH", `/v1/marks/${mark}`, { text: `e${step}` }),
  submit: () => json("POST", "/v1/feedback/submit", {}),
};

const ids = ["a", "b", "c"];
const op = arb((rng) => ({ op: oneOf(Object.keys(REQUESTS)).gen(rng), id: oneOf(ids).gen(rng), to: oneOf(ids).gen(rng) }));

// Each server names its own Marks and commits, so requests are built from that server's own state.
async function request(server, { op, id, to }, step) {
  const read = async (path) => (await server.send(path)).json();
  const board = await read("/v1/board");
  const { revisions = [] } = await read(`/v1/cards/${id}/history`);
  return REQUESTS[op]({
    id,
    to,
    step,
    base: board.cards.find((c) => c.id === id)?.baseVersion ?? null,
    mark: board.marks.map((m) => m.id).sort()[0] ?? "m999",
    oldest: revisions.at(-1)?.sha ?? NO_HASH.slice(0, 40),
  });
}

async function outcome(server, step, at) {
  const reply = await server.send(...(await request(server, step, at)));
  const error = reply.ok ? undefined : (await reply.json()).error?.code;
  const board = await (await server.send("/v1/board")).json();
  const cards = [];
  for (const { id, title, kind, rev } of board.cards) {
    const detail = await server.send(`/v1/cards/${id}?raw=1`, { headers: { accept: "application/json" } });
    cards.push({ id, title, kind, rev, content: (await detail.json()).content });
  }
  return {
    status: reply.status,
    error,
    cards: cards.sort((a, b) => (a.id < b.id ? -1 : 1)),
    edges: board.edges.map((e) => `${e.from}->${e.to}`).sort(),
    marks: board.marks.map((m) => `${m.text} ${m.status} ${m.target?.cardId ?? "floor"}`).sort(),
  };
}

it("answers any run of requests like the main server", async () => {
  await forAll("worker-parity", array(op, 10), async (steps) => {
    const main = await mainServer();
    const cloudflare = worker();
    try {
      for (const [at, step] of steps.entries()) {
        const expected = await outcome(main, step, at);
        expect(await outcome(cloudflare, step, at), `${at}: ${JSON.stringify(step)}`).toEqual(expected);
      }
    } finally {
      await main.close();
      await cloudflare.close();
    }
  }, { runs: 200 });
}, 60_000);
