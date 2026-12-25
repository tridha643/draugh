import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { existsSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import type { ISql, Sql } from "postgres";
import { baseVersionOf, parseInstanceId } from "../../domain/board-ids.ts";
import { cardExtensionForKind } from "../../domain/card-meta.ts";
import type { Palette } from "../../domain/board.ts";
import { parseTraceContent } from "../../domain/trace.ts";
import { parseBacklog } from "../events/event-log-file.ts";
import { BoardFile, decodeRetries, EMPTY_BOARD, KEYFRAME_INTERVAL, saveBody, type StoredCard } from "./records.ts";
import { saveRevision, writeBoardRecords } from "./tables.ts";
import { writeIdempotencyEntries } from "./idempotency-rows.ts";

const execFileAsync = promisify(execFile);
const GIT_ARGS_PREFIX = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"] as const;

const parseBatchBlob = (
  raw: Buffer,
  offset: number,
): { readonly content: string; readonly nextOffset: number } | null => {
  const start = raw.indexOf(0x0a, offset) + 1;
  const parts = raw.subarray(offset, start).toString("utf8").split(" ");
  if (parts.length !== 3 || parts[1] !== "blob") return null;
  const size = Number(parts[2]);
  const end = start + size;
  if (!Number.isSafeInteger(size) || size < 0 || raw[end] !== 0x0a) return null;
  return { content: raw.subarray(start, end).toString("utf8"), nextOffset: end + 1 };
};

export const parseCatFileBatch = (raw: Buffer, count: number): ReadonlyArray<string> | null => {
  const out: Array<string> = [];
  let offset = 0;
  while (offset !== raw.length) {
    const entry = parseBatchBlob(raw, offset);
    if (entry === null) return null;
    out.push(entry.content);
    offset = entry.nextOffset;
  }
  return out.length === count ? out : null;
};

const readGitBlobsBatch = async (boardDir: string, specs: ReadonlyArray<string>) => {
  const child = spawn("git", ["-C", boardDir, ...GIT_ARGS_PREFIX, "cat-file", "--batch"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const [[code], raw] = await Promise.all([
    once(child, "close"),
    buffer(child.stdout),
    pipeline(Readable.from([specs.join("\n")]), child.stdin),
  ]);
  const parsed = code === 0 ? parseCatFileBatch(raw, specs.length) : null;
  if (!parsed) throw new Error("Incomplete Git blob batch");
  return parsed;
};

const decodeSource = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toEncoded(BoardFile)));
const importBoard = (source: string) => {
  const raw = decodeSource(source);
  const board = Schema.decodeSync(BoardFile)(raw);
  const oldPosts = new Set(raw.cards.filter((c) => c.kind === "x-post").map((c) => c.id));
  const cardPath = (card: StoredCard) =>
    `cards/${card.id}.${oldPosts.has(card.id) ? "x.json" : cardExtensionForKind(card.kind)}`;
  return { board, cardPath };
};

export const readContainedText = async (boardDir: string, path: string): Promise<string> => {
  if ((await lstat(path)).isSymbolicLink()) throw new Error("Invalid board symlink");
  const [realRoot, realTarget] = await Promise.all([realpath(boardDir), realpath(path)]);
  if (!realTarget.startsWith(`${realRoot}${sep}`)) throw new Error(`path escapes board root: ${path}`);
  return readFile(realTarget, "utf8");
};

const importBodies = async (tx: ISql, key: string, cards: readonly StoredCard[], contents: readonly string[]) => {
  for (const [index, card] of cards.entries()) {
    const body = contents[index];
    if (body === undefined || baseVersionOf(body) !== card.baseVersion)
      throw new Error(`Invalid legacy body for ${card.id}`);
    await saveBody(tx, key, card.baseVersion, body);
  }
};

const parseEntry = (line: string) => {
  const [sha, name, at, message, id, rev] = line.split("\0");
  if (!sha || !name || !at || message === undefined) throw new Error("Incomplete legacy history");
  return { sha, name, at, message, id, rev };
};

const importHistory = async (tx: ISql, key: string, dir: string) => {
  const git = async (...args: string[]) =>
    (await execFileAsync("git", ["-C", dir, ...GIT_ARGS_PREFIX, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  if ((await lstat(join(dir, ".git"))).isSymbolicLink()) throw new Error("Invalid legacy Git directory");
  const refs = await git("show-ref", "--head").catch((err: unknown) => {
    if (err instanceof Error && "code" in err && err.code === 1) return null;
    throw err;
  });
  if (refs === null) return null;
  const head = (await git("rev-parse", "HEAD")).trim();
  const log = await git(
    "log",
    "--reverse",
    "--first-parent",
    "--format=%H%x00%an%x00%aI%x00%s%x00%(trailers:key=Desk-Card,valueonly,separator=%x2C)%x00%(trailers:key=Desk-Rev,valueonly,separator=%x2C)",
    head,
    "--",
    "board.json",
  );
  const seen = new Set<string>();
  for (const line of log.trimEnd().split("\n").filter(Boolean)) {
    const { sha, name, at, message, id, rev } = parseEntry(line);
    const { board, cardPath } = importBoard(await git("show", `${sha}:board.json`));
    const missing = board.cards.filter((c) => !seen.has(c.baseVersion));
    if (missing.length) {
      await importBodies(
        tx,
        key,
        missing,
        await readGitBlobsBatch(
          dir,
          missing.map((c) => `${sha}:${cardPath(c)}`),
        ),
      );
      for (const c of missing) seen.add(c.baseVersion);
    }
    const card = board.cards.find((c) => c.id === id && c.rev === Number(rev));
    await saveRevision(tx, key, { sha, author: parseInstanceId(name), message, at, card }, { state: board });
  }
  return head;
};

export const initializeBoard = async (sql: Sql, key: string, dir: string, palette: Palette) => {
  await sql.begin(async (tx) => {
    const inserted = await tx`
      insert into draugh_boards(board,seq,palette,normalized)
      values (${key},0,${palette},true)
      on conflict do nothing returning board`;
    if (!inserted.length) return;
    const read = async (name: string, fallback: string) =>
      existsSync(join(dir, name)) ? readContainedText(dir, join(dir, name)) : fallback;
    const head = existsSync(join(dir, ".git")) ? await importHistory(tx, key, dir) : null;
    const { board, cardPath } = importBoard(
      head
        ? await readContainedText(dir, join(dir, "board.json"))
        : await read("board.json", JSON.stringify({ ...EMPTY_BOARD, palette })),
    );
    await importBodies(
      tx,
      key,
      board.cards,
      await Promise.all(board.cards.map((c) => readContainedText(dir, join(dir, cardPath(c))))),
    );
    const retries = decodeRetries(await read("idempotency.json", "{}"));
    const trace = existsSync(join(dir, "trace.json"))
      ? parseTraceContent(await readContainedText(dir, join(dir, "trace.json"))).steps
      : [];
    const traceJson = JSON.stringify(trace);
    const traceHash = createHash("md5").update(traceJson).digest("hex");
    await writeBoardRecords(tx, key, board);
    await writeIdempotencyEntries(tx, key, retries);
    const commitsSinceKeyframe = head === null ? 0 : KEYFRAME_INTERVAL;
    await tx`
      update draugh_boards
      set seq=${board.seq},
          head=${head},
          palette=${board.palette},
          mark_counter=${board.markCounter},
          commits_since_keyframe=${commitsSinceKeyframe},
          trace=${traceJson},
          trace_hash=${traceHash}
      where board=${key}`;
    const backlog = join(dir, "events.ndjson");
    if (!existsSync(backlog)) return;
    for (const event of parseBacklog(await readContainedText(dir, backlog), 1000)) {
      await tx`insert into draugh_events(board,seq,event) values(${key},${event.seq},${JSON.stringify(event)}) on conflict do nothing`;
    }
  });
};
