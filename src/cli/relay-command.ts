import { mkdir, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { uniqueHexBoard } from "../domain/hex.ts";
import { BadRequestError } from "../ports/errors.ts";
import { parseBoardId } from "../domain/workspace.ts";
import { usageError } from "./cli-args.ts";
import { type CliCommand, type CliIo, type LocalCtx, remoteBase } from "./cli-context.ts";
import { matchesTitle, readCapture, readEvidence } from "./hex-bundle.ts";

const workspace = Schema.decodeUnknownSync(
  Schema.Struct({
    boards: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        generation: Schema.optionalKey(Schema.String),
        settled: Schema.Boolean,
      }),
    ),
  }),
);
const receipt = Schema.is(Schema.Struct({ seq: Schema.Int, count: Schema.Int, markIds: Schema.Array(Schema.String) }));

const remote = (io: CliIo, base: string, board: string) => {
  const request = (path: string, init?: RequestInit) =>
    io.fetchImpl(base + path, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([io.signal, AbortSignal.timeout(30000)]),
    });
  const destination = async () => {
    const response = await request("/v1/workspace");
    if (!response.ok) throw new Error(`Workspace HTTP ${response.status}`);
    const { boards } = workspace(await response.json());
    const selected = uniqueHexBoard(boards, board);
    if (!selected) return null;
    return { boardName: selected.name, generation: selected.generation ?? null };
  };
  return {
    destination,
    async send(body: string) {
      const response = await request(`/v1/feedback/hex?board=${board}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (response.status >= 500 || [408, 429].includes(response.status)) throw new Error("Retry delivery");
      if (!response.ok) return response.status;
      if (!receipt(await response.json())) throw new Error("Missing receipt");
      return 0;
    },
  };
};

const openQueue = (db: DatabaseSync, folder: string, target: string, started: number) => {
  db.exec(`create table if not exists pairing(folder text primary key,target text,since integer);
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
  const finish = db.prepare("update captures set delivered=1 where id=?");
  return {
    requireActive() {
      if (!active.get(folder, target)) throw usageError("Held locally. Folder paired with another destination.");
    },
    pending(id: string, createdAtMs: number) {
      claim.run(id, folder, target, createdAtMs);
      return pending.get(id, target) !== undefined;
    },
    delivered: (id: string) => finish.run(id),
  };
};

const holdReason = (capture: Awaited<ReturnType<typeof readCapture>>, name: string) => {
  if (!matchesTitle(capture, name)) return "Held locally. Missing, different or changing Board title";
  if (capture.transcript.missing?.retry) return "Waiting for Hex to finish transcription";
  return null;
};

const connect = async (io: CliIo, folder: string, base: string, board: string, db: DatabaseSync, started: number) => {
  const server = remote(io, base, board);
  const target = await server.destination();
  if (target === null) throw usageError("Held locally. Board missing, settled or name ambiguous.");
  const queue = openQueue(db, folder, JSON.stringify([base, board, target]), started);
  io.log(`Watching ${folder} for ${target.boardName} · Draugh (${board})`);
  const done = new Set<string>();
  const tell = new Map<string, string>();
  const stillPaired = async () => {
    const current = await server.destination();
    queue.requireActive();
    return current?.generation === target.generation && current.boardName === target.boardName;
  };
  const deliver = async (name: string) => {
    const dir = join(folder, name);
    const capture = await readCapture(dir).catch(() => null);
    if (capture === null) return "Waiting for a complete Hex manifest";
    if (!queue.pending(capture.id, capture.createdAtMs)) return null;
    const reason = holdReason(capture, target.boardName);
    if (reason !== null) return reason;
    const evidence = await readEvidence(dir, capture).catch(() => null);
    if (evidence === null) return "Waiting for a complete Hex contact sheet";
    if (!(await stillPaired())) return "Held locally. Board changed, settled or ambiguous";
    const status = await server.send(JSON.stringify({ ...target, ...evidence }));
    if (status !== 0) {
      done.add(name);
      return `Held locally. Draugh HTTP ${status}. Check the capture and restart the relay to retry.`;
    }
    queue.delivered(capture.id);
    io.log(`Sent ${evidence.notes.length} ${evidence.notes.length === 1 ? "Mark" : "Marks"} to ${board}`);
    return null;
  };
  return async () => {
    queue.requireActive();
    let clear = true;
    for (const file of await readdir(folder, { withFileTypes: true })) {
      if (!file.isDirectory() || !file.name.endsWith(".hexannotation") || done.has(file.name)) continue;
      const reason = await deliver(file.name);
      if (reason === null) done.add(file.name);
      else {
        if (tell.get(file.name) !== reason) io.error(`${file.name}: ${reason}`);
        tell.set(file.name, reason);
        clear = false;
      }
    }
    return clear;
  };
};

const validated = (ctx: LocalCtx) => {
  const { cli } = ctx;
  const base = remoteBase(ctx);
  const url = URL.parse(String(base));
  const id = cli.values.get("board") ?? "";
  const board = parseBoardId(id);
  const path = cli.values.get("folder");
  if (cli.pos.join(" ") !== "connect" || !path || !board || !url || url.protocol !== "https:" || base !== url.origin)
    throw usageError("Usage: draugh relay connect --url https://host --board <id> --folder <Hex capture.folder>");
  return { base: url.origin, board, path };
};

export const relayCommand: CliCommand = async (ctx) => {
  const started = Date.now();
  const { cli, io } = ctx;
  const { base, board, path } = validated(ctx);
  const folder = await realpath(path);
  const state = join(io.home, ".local", "state", "draugh");
  await mkdir(state, { recursive: true, mode: 0o700 });
  using db = new DatabaseSync(join(state, "hex.sqlite"));
  const start = () => connect(io, folder, base, board, db, started);
  if (cli.booleans.has("once")) {
    const scan = await start();
    return (await scan()) ? 0 : 1;
  }
  let scan: Awaited<ReturnType<typeof start>> | undefined;
  let delay = 1000;
  while (!io.signal.aborted) {
    try {
      scan ??= await start();
      await scan();
      delay = 1000;
    } catch (err) {
      io.error(
        err instanceof BadRequestError
          ? err.message
          : "Hex relay paused. Check the connection and human access. Retrying.",
      );
      delay = Math.min(30000, delay * 2);
    }
    await io.wait(delay, undefined, { signal: io.signal }).catch(() => undefined);
  }
  return 0;
};
