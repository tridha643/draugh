import { mkdir, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { relayRemote, type Target, type Capture } from "./relay-remote.ts";
import { BadRequestError } from "../ports/errors.ts";
import { parseBoardId } from "../domain/workspace.ts";
import { installRelay, manageRelay } from "./relay-service.ts";
import { heldCaptures, openQueue } from "./relay-queue.ts";
import { usageError } from "./cli-args.ts";
import { type CliCommand, type CliIo, type LocalCtx, printJson, remoteBase } from "./cli-context.ts";
import { matchesTitle, readCapture, readEvidence } from "./hex-bundle.ts";

const checkedTarget = (capture: Capture, target: Target | null) => {
  if (capture.target.mode === "display" && !capture.windows?.length)
    return { reason: "Held locally. No Hex window list. Linux display routing is unsupported." };
  if (!target || !matchesTitle(capture, target.boardName))
    return {
      reason: "Held locally. No single accessible Board matches all recorded titles. A shared sheet cannot be split.",
    };
  if (capture.transcript.missing?.retry) return { reason: "Waiting for Hex to finish transcription" };
  return target;
};

const connect = async (
  io: CliIo,
  folder: string,
  base: string,
  board: string | null,
  db: DatabaseSync,
  started: number,
) => {
  const server = relayRemote(io, base);
  const fixed = board ? await server.destination({ board }) : null;
  if (board && !fixed) throw usageError("Held locally. Board missing, settled or name ambiguous.");
  const pairing = fixed ? [base, board, { boardName: fixed.boardName, generation: fixed.generation }] : [base];
  const queue = openQueue(db, folder, JSON.stringify(pairing), started);
  io.log(
    fixed
      ? `Watching ${folder} for ${fixed.boardName} · Draugh (${board})`
      : `Watching ${folder} for accessible Draugh Boards`,
  );
  const done = new Set<string>();
  const tell = new Map<string, string>();
  const stillPaired = async (target: Target) => {
    const current = await server.destination(target);
    queue.requireActive();
    return current?.generation === target.generation && current.boardName === target.boardName;
  };
  const submit = async (dir: string, name: string, capture: Capture, target: Target) => {
    const evidence = await readEvidence(dir, capture).catch(() => null);
    if (evidence === null) return "Waiting for a complete Hex contact sheet";
    if (!(await stillPaired(target))) return "Held locally. Board changed, settled or ambiguous";
    const { board, boardName, generation } = target;
    const status = await server.send(board, JSON.stringify({ boardName, generation, ...evidence }));
    if (status !== 0) {
      done.add(name);
      return `Held locally. Draugh HTTP ${status}. Check the capture and restart the relay to retry.`;
    }
    queue.delivered(capture.id);
    io.log(`Sent ${evidence.notes.length} ${evidence.notes.length === 1 ? "Mark" : "Marks"} to ${board}`);
    return null;
  };
  const deliver = async (name: string) => {
    const dir = join(folder, name);
    const capture = await readCapture(dir).catch(() => null);
    if (capture === null) return "Waiting for a complete Hex manifest";
    if (!queue.pending(capture.id, capture.createdAtMs)) return null;
    const target = fixed ?? (await server.destination(capture));
    if (!queue.route(capture.id, JSON.stringify(target)))
      return "Held locally. Original Board unavailable or ambiguous.";
    const checked = checkedTarget(capture, target);
    if ("reason" in checked) {
      if (!target) done.add(name);
      return checked.reason;
    }
    return submit(dir, name, capture, checked);
  };
  const record = (name: string, reason: string | null) => {
    if (reason === null) {
      queue.held(name, null);
      done.add(name);
      return;
    }
    if (tell.get(name) === reason) return;
    queue.held(name, reason);
    io.error(`${name}: ${reason}`);
    tell.set(name, reason);
  };
  return async () => {
    queue.requireActive();
    let failure: unknown;
    let clear = true;
    for (const file of await readdir(folder, { withFileTypes: true })) {
      if (!file.isDirectory() || !file.name.endsWith(".hexannotation") || done.has(file.name)) continue;
      try {
        const reason = await deliver(file.name);
        record(file.name, reason);
        if (reason !== null) clear = false;
      } catch (err) {
        queue.held(file.name, "Waiting to retry delivery");
        failure = err;
      }
    }
    if (failure) throw failure;
    return clear;
  };
};

const boardFlag = (id: string | undefined) => {
  if (id === undefined) return null;
  const board = parseBoardId(id);
  if (!board) throw usageError("Usage: draugh relay connect requires a valid Board ID");
  return board;
};

const validated = (ctx: LocalCtx) => {
  const { cli } = ctx;
  for (const key of cli.values.keys()) {
    if (!["url", "folder", "board"].includes(key))
      throw usageError("Usage: draugh relay connect or install accepts --url, --folder and --board");
  }
  const base = remoteBase(ctx);
  const url = URL.parse(String(base));
  const board = boardFlag(cli.values.get("board"));
  const path = cli.values.get("folder");
  if (!path || !url || url.protocol !== "https:" || base !== url.origin)
    throw usageError("Usage: draugh relay connect --url https://host [--board <id>] --folder <Hex capture.folder>");
  return { base: url.origin, board, path };
};

export const relayCommand: CliCommand = async (ctx) => {
  const started = Date.now();
  const { cli, io } = ctx;
  const action = cli.pos.join(" ");
  if (action !== "connect" && action !== "install" && action !== "held") return manageRelay(io, action);
  const state = join(io.home, ".local", "state", "draugh");
  await mkdir(state, { recursive: true, mode: 0o700 });
  using db = new DatabaseSync(join(state, "hex.sqlite"));
  const held = heldCaptures(db);
  if (action === "held") return printJson(io, held.all());
  const { base, board, path } = validated(ctx);
  const folder = await realpath(path);
  if (action === "install") return installRelay(io, base, board, folder);
  return await watch(io, () => connect(io, folder, base, board, db, started), cli.booleans.has("once"));
};

const watch = async (io: CliIo, start: () => ReturnType<typeof connect>, once: boolean) => {
  if (once) {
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
