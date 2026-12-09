import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { Effect, Layer, Option, Predicate, Schema, Semaphore } from "effect";
import type { CardRevision, PatchFrameRequest } from "../../domain/api.ts";
import {
  AgentPrimitive,
  BaseVersion,
  CanvasFrame,
  CanvasShape,
  CardId,
  CardKind,
  CardMeta,
  Edge,
  type EdgeChange,
  Frame,
  HtmlKits,
  InstanceId,
  MarkRecord,
  Palette,
  Seq,
  baseVersionOf,
  cardExtensionForKind,
  parseInstanceId,
  resolveCardKits,
  resolveCardMeta,
  replaceIncomingEdges,
  toggledEdges,
  type BoardState,
  type CardRecord,
  type HtmlKit,
  type MarkId,
} from "../../domain/board.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../../domain/limits.ts";
import { detachRemovedTargets } from "../../domain/mark-targets.ts";
import { AUTOFIT_HYSTERESIS_PX, clampAutoHeight, resolveFrame } from "../../domain/sizing.ts";
import { parseTraceContent, type TraceStep } from "../../domain/trace.ts";
import type { BoardSnapshotSummary } from "../../domain/views.ts";
import { ConflictError, InternalError } from "../../ports/errors.ts";
import {
  GitBoardStore,
  type CommitCardInput,
  type GitBoardStoreShape,
  type RevertCardInput,
} from "../../ports/git-store.ts";
import { writeAtomicFile } from "../fs/atomic.ts";

const execFileAsync = promisify(execFile);

const StoredCard = Schema.Struct({
  id: CardId,
  kind: CardKind,
  title: Schema.String,
  frame: Frame,
  baseVersion: BaseVersion,
  rev: Schema.Int,
  seq: Seq,
  author: InstanceId,
  updatedAt: Schema.String,
  kits: Schema.optionalKey(HtmlKits),
  meta: Schema.optionalKey(CardMeta),
});
type StoredCard = typeof StoredCard.Type;

const BoardFile = Schema.Struct({
  seq: Seq,
  palette: Palette,
  markCounter: Schema.Int,
  cards: Schema.Array(StoredCard),
  edges: Schema.Array(Edge),
  marks: Schema.Array(MarkRecord),
  /** Absent in boards written before `canvas_draw` existed. */
  agentPrimitives: Schema.optionalKey(Schema.Array(AgentPrimitive)),
  /** Absent in boards written before human canvas shapes persisted. */
  canvasShapes: Schema.optionalKey(Schema.Array(CanvasShape)),
  canvasFrames: Schema.optionalKey(Schema.Array(CanvasFrame)),
});
type BoardFile = typeof BoardFile.Type;
const decodeBoardFile = Schema.decodeUnknownSync(Schema.fromJsonString(BoardFile));

/** Replay record: the card as committed by `sha`; content is re-read from git on replay. */
const IdempotencyEntry = Schema.Struct({ fingerprint: Schema.String, sha: Schema.String, card: StoredCard });
type IdempotencyEntry = typeof IdempotencyEntry.Type;

const IdempotencyFile = Schema.Record(Schema.String, IdempotencyEntry);
type IdempotencyFile = typeof IdempotencyFile.Type;

/** `trace.json` is a disposable side file: steps that no longer fit `TraceStep` are dropped, never fatal. */
const loadTrace = async (boardDir: string, path: string): Promise<ReadonlyArray<TraceStep>> =>
  existsSync(path) ? parseTraceContent(await readContainedText(boardDir, path)).steps : [];

const EMPTY_BOARD: BoardFile = { seq: 0, palette: "night", markCounter: 0, cards: [], edges: [], marks: [] };
/** Side files and other boards' storage that never belong in board history. */
const IGNORED = [
  "idempotency.json",
  "auth.json",
  "cursors.json",
  "events.ndjson",
  "workspace.json",
  "trace.json",
  "boards/",
  "*.tmp",
];

const SHA_HEX_RE = /^[0-9a-f]{40}$/;
const GIT_REV_SHA_RE = /^[0-9a-f]{7,40}$/;
/** Committer identity appended to a fresh repo's `.git/config`; same result as two `git config` spawns. */
const DESK_IDENTITY = "[user]\n\tname = desk\n\temail = desk@localhost\n";

/** Validates a git commit SHA revspec before passing it to `git` (rejects flags, refs, and option injection). */
export const isValidGitSha = (sha: string): boolean => GIT_REV_SHA_RE.test(sha);

/** Upserts one idempotency replay record while capping the table to the newest `MAX_IDEMPOTENCY_ENTRIES`. */
export const putIdempotencyEntry = (
  current: IdempotencyFile,
  slot: string,
  entry: IdempotencyEntry,
): IdempotencyFile => {
  const entries = Object.entries(current).filter(([key]) => key !== slot);
  entries.push([slot, entry]);
  return Object.fromEntries(entries.slice(-MAX_IDEMPOTENCY_ENTRIES));
};

interface HistoryCacheEntry {
  readonly key: string;
  readonly limit: number;
  readonly complete: boolean;
  readonly revisions: ReadonlyArray<CardRevision>;
}

interface StoreState {
  readonly head: string | null;
  readonly board: BoardFile;
  readonly contents: ReadonlyMap<string, string>;
  readonly cardsById: ReadonlyMap<CardId, CardRecord>;
  readonly marksById: ReadonlyMap<MarkId, MarkRecord>;
  readonly idempotency: IdempotencyFile;
}

const GIT_ARGS_PREFIX = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"] as const;

const parseBatchBlob = (
  raw: Buffer,
  offset: number,
): { readonly content: string; readonly nextOffset: number } | null => {
  const nl = raw.indexOf(0x0a, offset);
  if (nl < offset) return null;
  const parts = raw.subarray(offset, nl).toString("utf8").split(" ");
  if (parts.length !== 3 || parts[1] !== "blob") return null;
  const size = Number(parts[2]);
  const start = nl + 1;
  const end = start + size;
  if (!Number.isSafeInteger(size) || size < 0 || end + 1 > raw.length) return null;
  return { content: raw.subarray(start, end).toString("utf8"), nextOffset: end + 1 };
};

/** Parses `git cat-file --batch` stdout for `count` expected blob entries. */
export const parseCatFileBatch = (raw: Buffer, count: number): ReadonlyArray<string> | null => {
  const out: Array<string> = [];
  let offset = 0;
  while (offset < raw.length) {
    const entry = parseBatchBlob(raw, offset);
    if (entry === null) return null;
    out.push(entry.content);
    offset = entry.nextOffset;
  }
  return out.length === count ? out : null;
};

/** Reads all requested `<sha>:<path>` blobs in one `git cat-file --batch` subprocess. */
const readGitBlobsBatch = (boardDir: string, specs: ReadonlyArray<string>): Promise<ReadonlyArray<string>> =>
  new Promise((resolveBatch, rejectBatch) => {
    const child = spawn("git", ["-C", boardDir, ...GIT_ARGS_PREFIX, "cat-file", "--batch"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Array<Buffer> = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("close", (code) => {
      const parsed = code === 0 ? parseCatFileBatch(Buffer.concat(chunks), specs.length) : null;
      if (parsed === null) rejectBatch(new Error());
      else resolveBatch(parsed);
    });
    child.stdin.end(`${specs.join("\n")}\n`);
  });

const internal = (message: string) => (cause: unknown) => new InternalError({ message, cause });

const cardPath = (card: Pick<StoredCard, "id" | "kind">): string =>
  `cards/${card.id}.${cardExtensionForKind(card.kind)}`;

/** The HTML kits and render hints a write keeps for its kind; each key is absent when empty. */
const cardExtras = (
  input: Pick<CommitCardInput, "kind" | "kits" | "meta">,
  current: Pick<StoredCard, "kits" | "meta"> | undefined,
): Pick<StoredCard, "kits" | "meta"> => {
  const kits = resolveCardKits(input.kind, input.kits, current?.kits);
  const meta = resolveCardMeta(input.kind, input.meta, current?.meta);
  return { ...(kits === undefined ? {} : { kits }), ...(meta === undefined ? {} : { meta }) };
};

const isMissingFile = (err: unknown): boolean => Predicate.hasProperty(err, "code") && err.code === "ENOENT";

const assertNotSymlink = async (path: string): Promise<void> => {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error(`refusing symlink path: ${path}`);
  } catch (err) {
    if (isMissingFile(err)) return;
    throw err;
  }
};

const isInsideDir = (realRoot: string, candidate: string): boolean =>
  candidate === realRoot || candidate.startsWith(`${realRoot}${sep}`);

const assertContainedDir = async (boardDir: string, targetDir: string): Promise<void> => {
  const [realRoot, realTargetDir] = await Promise.all([realpath(boardDir), realpath(targetDir)]);
  if (!isInsideDir(realRoot, realTargetDir)) throw new Error(`path escapes board root: ${targetDir}`);
};

const readContainedText = async (boardDir: string, path: string): Promise<string> => {
  await assertNotSymlink(path);
  const [realRoot, realTarget] = await Promise.all([realpath(boardDir), realpath(path)]);
  if (!realTarget.startsWith(`${realRoot}${sep}`)) throw new Error(`path escapes board root: ${path}`);
  return readFile(realTarget, "utf8");
};

const writeAtomicAsync = async (boardDir: string, path: string, text: string): Promise<void> => {
  await assertNotSymlink(path);
  await assertContainedDir(boardDir, dirname(path));
  await writeAtomicFile(path, text);
};

const writeJsonPretty = (boardDir: string, path: string, value: unknown): Promise<void> =>
  writeAtomicAsync(boardDir, path, `${JSON.stringify(value, null, 2)}\n`);

const writeJsonCompact = (boardDir: string, path: string, value: unknown): Promise<void> =>
  writeAtomicAsync(boardDir, path, `${JSON.stringify(value)}\n`);

/** Appends whichever `IGNORED` entries an existing `.gitignore` lacks; boards created before workspaces gain them. */
const ensureGitignore = async (boardDir: string, path: string): Promise<void> => {
  const current = existsSync(path) ? await readContainedText(boardDir, path) : "";
  const present = new Set(current.split("\n"));
  const missing = IGNORED.filter((line) => !present.has(line));
  if (missing.length === 0) return;
  const lead = current === "" || current.endsWith("\n") ? current : `${current}\n`;
  await writeAtomicAsync(boardDir, path, `${lead}${missing.join("\n")}\n`);
};

/** Gives a repo `git init` just created the `desk` committer identity, then tops up `.gitignore`. */
const writeRepoFiles = async (boardDir: string, fresh: boolean): Promise<void> => {
  if (fresh) await appendFile(join(boardDir, ".git", "config"), DESK_IDENTITY);
  await ensureGitignore(boardDir, join(boardDir, ".gitignore"));
};

const readJsonFileAsync = async <S extends Schema.Top & { readonly DecodingServices: never }>(
  boardDir: string,
  path: string,
  schema: S,
  fallback: S["Type"],
): Promise<S["Type"]> => {
  if (!existsSync(path)) return fallback;
  return Schema.decodeUnknownSync(Schema.fromJsonString(schema))(await readContainedText(boardDir, path));
};

/** Reads the loose HEAD SHA directly from `.git/HEAD` (+ ref file) to avoid spawning `git rev-parse HEAD`. */
const readHeadShaFast = async (boardDir: string): Promise<string | null> => {
  try {
    const headRaw = (await readFile(join(boardDir, ".git", "HEAD"), "utf8")).trim();
    const sha = headRaw.startsWith("ref: ")
      ? (await readFile(join(boardDir, ".git", headRaw.slice(5)), "utf8")).trim()
      : headRaw;
    return SHA_HEX_RE.test(sha) ? sha : null;
  } catch {
    return null;
  }
};

const fingerprintOf = (payload: unknown): string => createHash("sha256").update(JSON.stringify(payload)).digest("hex");

const slotOf = (author: string, key: string): string => `${author}\u0000${key}`;

const toRecord = (card: StoredCard, content: string): CardRecord => ({ ...card, content });

const buildCardsIndex = (
  cards: ReadonlyArray<StoredCard>,
  contents: ReadonlyMap<string, string>,
): Map<CardId, CardRecord> => new Map(cards.map((card) => [card.id, toRecord(card, contents.get(card.id) ?? "")]));

const buildMarksIndex = (marks: ReadonlyArray<MarkRecord>): Map<MarkId, MarkRecord> =>
  new Map(marks.map((mark) => [mark.id, mark]));

const nowIso = (): string => new Date().toISOString();

const singleLine = (text: string): string => text.replace(/\s+/g, " ").trim() || "update";

const upsertCard = (cards: ReadonlyArray<StoredCard>, card: StoredCard): ReadonlyArray<StoredCard> => [
  ...cards.filter((c) => c.id !== card.id),
  card,
];

const upsertMap = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V): Map<K, V> => {
  const next = new Map(map);
  next.delete(key);
  next.set(key, value);
  return next;
};

const cardFileChanges = (
  current: CardRecord | undefined,
  card: StoredCard,
  content: string,
): Pick<CommitDelta, "writtenCards" | "removedPaths"> => {
  const kindChanged = current !== undefined && current.kind !== card.kind;
  const contentChanged = current === undefined || current.content !== content || kindChanged;
  return {
    ...(contentChanged ? { writtenCards: [{ path: cardPath(card), content }] } : {}),
    ...(kindChanged ? { removedPaths: [cardPath(current)] } : {}),
  };
};

const REVISION_RE = /^Desk-Rev: (\d+)$/m;
const BASE_VERSION_RE = /^Desk-Base-Version: (\S+)$/m;
const decodeBaseVersion = Schema.decodeUnknownOption(BaseVersion);
const decodeMarkId = Schema.decodeSync(MarkRecord.fields.id);

const parseRevision = (record: string): ReadonlyArray<CardRevision> => {
  const [sha = "", authorRaw = "", at = "", message = "", body = ""] = record.trim().split("\u001f");
  const author = parseInstanceId(authorRaw);
  const rev = Number(REVISION_RE.exec(body)?.[1] ?? Number.NaN);
  const baseVersion = Option.getOrNull(decodeBaseVersion(BASE_VERSION_RE.exec(body)?.[1]));
  if (author === null || baseVersion === null || !Number.isInteger(rev)) return [];
  return [{ sha, rev, label: `v${rev}`, baseVersion, author, message, at }];
};

const BOARD_LOG_FORMAT = "--format=%H%x1f%an%x1f%aI%x1f%s";
const decodeBoardCommit = Schema.decodeUnknownOption(
  Schema.Tuple([Schema.String, InstanceId, Schema.String, Schema.String]),
);

/** One `git log` line as an Activity entry; commits whose author is not an instance id are skipped. */
const parseBoardCommit =
  (head: string) =>
  (line: string): ReadonlyArray<BoardSnapshotSummary> =>
    Option.toArray(decodeBoardCommit(line.split("\u001f"))).map(([sha, author, at, message]) => ({
      sha,
      shortSha: sha.slice(0, 7),
      message,
      author,
      at,
      isHead: sha === head,
    }));

interface WrittenFile {
  readonly path: string;
  readonly content: string;
}

const loadInitialState = async (
  boardDir: string,
  boardPath: string,
  idempotencyPath: string,
  head: string | null,
  defaultPalette: Palette,
) => {
  const [board, idempotency] = await Promise.all([
    readJsonFileAsync(boardDir, boardPath, BoardFile, { ...EMPTY_BOARD, palette: defaultPalette }),
    readJsonFileAsync(boardDir, idempotencyPath, IdempotencyFile, {}),
  ]);
  const entries = await Promise.all(
    board.cards.map(
      async (card) => [card.id, await readContainedText(boardDir, join(boardDir, cardPath(card)))] as const,
    ),
  );
  const contents = new Map(entries);
  return {
    head,
    board,
    contents,
    cardsById: buildCardsIndex(board.cards, contents),
    marksById: buildMarksIndex(board.marks),
    idempotency,
  } satisfies StoreState;
};

interface CommitDelta {
  readonly board: BoardFile;
  readonly contents: ReadonlyMap<string, string>;
  readonly cardsById: ReadonlyMap<CardId, CardRecord>;
  readonly marksById: ReadonlyMap<MarkId, MarkRecord>;
  readonly writtenCards?: ReadonlyArray<WrittenFile>;
  readonly removedPaths?: ReadonlyArray<string>;
}

/** `delta` with every mark pinned to an object it removed re-saved as a free-floating note at the delta's `seq`. */
const detachOrphanedMarks = (before: BoardFile, delta: CommitDelta): CommitDelta => {
  const seq = delta.board.seq;
  const detached = new Map(
    detachRemovedTargets(before, delta.board, delta.board.marks).map((mark) => [mark.id, { ...mark, seq }]),
  );
  const marks = delta.board.marks.map((mark) => detached.get(mark.id) ?? mark);
  return { ...delta, board: { ...delta.board, marks }, marksById: new Map([...delta.marksById, ...detached]) };
};

/** Local git working tree at `boardDir`: card bodies in `cards/`, layout in `board.json`, one commit per mutation. */
export const makeGitBoardStore = (
  boardDir: string,
  defaultPalette: Palette = "night",
): Effect.Effect<GitBoardStoreShape, InternalError> =>
  Effect.gen(function* () {
    const boardPath = join(boardDir, "board.json");
    const idempotencyPath = join(boardDir, "idempotency.json");
    const tracePath = join(boardDir, "trace.json");

    const git = (...args: ReadonlyArray<string>): Effect.Effect<string, InternalError> =>
      Effect.tryPromise({
        try: async () =>
          (
            await execFileAsync("git", ["-C", boardDir, ...GIT_ARGS_PREFIX, ...args], {
              maxBuffer: 64 * 1024 * 1024,
            })
          ).stdout,
        catch: internal(`git ${args[0] ?? ""} failed`),
      });

    /** Creates the board directory and repo; yields `true` when it ran `git init` on a fresh one. */
    const initRepo = Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: () => mkdir(join(boardDir, "cards"), { recursive: true }),
        catch: internal("cannot create board directory"),
      });
      const fresh = !existsSync(join(boardDir, ".git"));
      if (fresh) yield* git("init", "-q");
      yield* Effect.tryPromise({
        try: () => writeRepoFiles(boardDir, fresh),
        catch: internal("cannot write .git/config or .gitignore"),
      });
      return fresh;
    });

    const readExistingHead = Effect.tryPromise({
      try: () => readHeadShaFast(boardDir),
      catch: internal("cannot read HEAD"),
    }).pipe(
      Effect.flatMap((fast) =>
        fast !== null
          ? Effect.succeed(fast)
          : git("rev-parse", "--verify", "-q", "HEAD").pipe(
              Effect.map((out) => out.trim() || null),
              Effect.orElseSucceed(() => null),
            ),
      ),
    );
    const fresh = yield* initRepo;
    // A repo `git init` just created has no commits, so skip both HEAD lookups.
    const head = fresh ? null : yield* readExistingHead;
    let state: StoreState = yield* Effect.tryPromise({
      try: () => loadInitialState(boardDir, boardPath, idempotencyPath, head, defaultPalette),
      catch: internal("cannot load board state"),
    });
    let trace: ReadonlyArray<TraceStep> = yield* Effect.tryPromise({
      try: () => loadTrace(boardDir, tracePath),
      catch: internal("cannot load trace.json"),
    });
    let cachedSnapshot: BoardState | null = null;
    const historyCache = new Map<CardId, HistoryCacheEntry>();
    const trackedPaths = new Set<string>(
      head === null ? [] : ["board.json", ...state.board.cards.map((card) => cardPath(card))],
    );
    const lock = yield* Semaphore.make(1);
    const serialized = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> => lock.withPermits(1)(effect);

    const resolveHeadSha = (): Effect.Effect<string, InternalError> =>
      Effect.promise(() => readHeadShaFast(boardDir)).pipe(
        Effect.flatMap((fast) =>
          fast !== null ? Effect.succeed(fast) : git("rev-parse", "HEAD").pipe(Effect.map((out) => out.trim())),
        ),
      );

    const writeDeltaFiles = async (delta: CommitDelta): Promise<void> => {
      await Promise.all(
        (delta.writtenCards ?? []).map((file) => writeAtomicAsync(boardDir, join(boardDir, file.path), file.content)),
      );
      await Promise.all([
        writeJsonPretty(boardDir, boardPath, delta.board),
        ...(delta.removedPaths ?? []).map((path) => rm(join(boardDir, path), { force: true })),
      ]);
    };

    const runGitCommit = (
      changedPaths: ReadonlyArray<string>,
      removedPaths: ReadonlyArray<string>,
      message: string,
      author: InstanceId,
    ): Effect.Effect<void, InternalError> => {
      const commitArgs = [
        "commit",
        "-q",
        "--no-verify",
        "--allow-empty",
        `--author=${author} <${author}>`,
        "-m",
        message,
      ];
      const allPaths = [...changedPaths, ...removedPaths];
      if (allPaths.every((p) => trackedPaths.has(p))) {
        return git(...commitArgs, "--", ...allPaths).pipe(Effect.asVoid);
      }
      const addArgs = state.head === null ? ["add", "-A"] : ["add", "-A", "--", ...allPaths];
      return git(...addArgs).pipe(Effect.andThen(git(...commitArgs)), Effect.asVoid);
    };

    /** Writes changed files in parallel, commits them, and swaps in-memory state on success. */
    const commit = (
      pending: CommitDelta,
      message: string,
      author: InstanceId,
    ): Effect.Effect<string, InternalError> => {
      const delta = detachOrphanedMarks(state.board, pending);
      const removedPaths = delta.removedPaths ?? [];
      const changedPaths = ["board.json", ...(delta.writtenCards ?? []).map((file) => file.path)];
      return Effect.gen(function* () {
        yield* Effect.tryPromise({ try: () => writeDeltaFiles(delta), catch: internal("cannot write board files") });
        yield* runGitCommit(changedPaths, removedPaths, message, author);
        const sha = yield* resolveHeadSha();
        for (const p of changedPaths) trackedPaths.add(p);
        for (const p of removedPaths) trackedPaths.delete(p);
        state = {
          ...state,
          board: delta.board,
          contents: delta.contents,
          cardsById: delta.cardsById,
          marksById: delta.marksById,
          head: sha,
        };
        cachedSnapshot = null;
        return sha;
      });
    };

    const showFile = (sha: string, path: string): Effect.Effect<string | null> =>
      isValidGitSha(sha)
        ? git("show", "--end-of-options", `${sha}:${path}`).pipe(Effect.orElseSucceed(() => null))
        : Effect.succeed(null);

    /** Returns the stored result for a repeated key, fails on a reused key, or `null` for a fresh key. */
    const replay = (
      author: InstanceId,
      key: string,
      fingerprint: string,
    ): Effect.Effect<CardRecord | null, ConflictError | InternalError> => {
      const prior = state.idempotency[slotOf(author, key)];
      if (prior === undefined) return Effect.succeed(null);
      if (prior.fingerprint !== fingerprint) {
        return Effect.fail(
          new ConflictError({
            message: "Idempotency-Key reused with a different payload",
            currentBaseVersion: state.cardsById.get(prior.card.id)?.baseVersion ?? null,
          }),
        );
      }
      const current = state.cardsById.get(prior.card.id);
      if (current !== undefined && current.baseVersion === prior.card.baseVersion) {
        return Effect.succeed(toRecord(prior.card, current.content));
      }
      return git("show", "--end-of-options", `${prior.sha}:${cardPath(prior.card)}`).pipe(
        Effect.map((content) => toRecord(prior.card, content)),
      );
    };

    interface WriteCard {
      readonly id: CardId;
      readonly kind: CardKind;
      readonly title: string;
      readonly content: string;
      readonly frame: Frame | undefined;
      readonly placement?: Frame | undefined;
      readonly edges: ReadonlyArray<Edge> | undefined;
      readonly kits?: ReadonlyArray<HtmlKit> | undefined;
      readonly meta?: CardMeta | undefined;
      readonly message: string;
      readonly author: InstanceId;
      readonly slot: string;
      readonly fingerprint: string;
    }

    const writeCard = (input: WriteCard): Effect.Effect<CardRecord, InternalError> => {
      const current = state.cardsById.get(input.id);
      const seq = state.board.seq + 1;
      const card: StoredCard = {
        id: input.id,
        kind: input.kind,
        title: input.title,
        frame: input.frame ?? current?.frame ?? input.placement ?? resolveFrame(input.kind, input.content, undefined),
        baseVersion: baseVersionOf(input.content),
        rev: (current?.rev ?? 0) + 1,
        seq,
        author: input.author,
        updatedAt: nowIso(),
        ...cardExtras(input, current),
      };
      const record = toRecord(card, input.content);
      const contents = new Map(state.contents).set(card.id, input.content);
      const cardsById = upsertMap(state.cardsById, card.id, record);
      const board: BoardFile = {
        ...state.board,
        seq,
        cards: upsertCard(state.board.cards, card),
        edges: replaceIncomingEdges(state.board.edges, card.id, input.edges),
      };
      const delta: CommitDelta = {
        board,
        contents,
        cardsById,
        marksById: state.marksById,
        ...cardFileChanges(current, card, input.content),
      };
      const trailers = `Desk-Card: ${card.id}\nDesk-Rev: ${card.rev}\nDesk-Base-Version: ${card.baseVersion}`;
      return Effect.gen(function* () {
        const sha = yield* commit(delta, `${singleLine(input.message)}\n\n${trailers}`, input.author);
        historyCache.delete(card.id);
        const idempotency = putIdempotencyEntry(state.idempotency, input.slot, {
          fingerprint: input.fingerprint,
          sha,
          card,
        });
        yield* Effect.tryPromise({
          try: () => writeJsonCompact(boardDir, idempotencyPath, idempotency),
          catch: internal("cannot write idempotency.json"),
        });
        state = { ...state, idempotency };
        return record;
      });
    };

    const commitCardLocked = (input: CommitCardInput): Effect.Effect<CardRecord, ConflictError | InternalError> => {
      const { author, idempotencyKey, placement: _placement, ...payload } = input;
      const fingerprint = fingerprintOf(["commit", payload]);
      return Effect.gen(function* () {
        const prior = yield* replay(author, idempotencyKey, fingerprint);
        if (prior !== null) return prior;
        const currentBaseVersion = state.cardsById.get(input.id)?.baseVersion ?? null;
        if (currentBaseVersion !== input.baseVersion) {
          const message = input.baseVersion === null ? "card already exists" : "stale baseVersion";
          return yield* new ConflictError({ message, currentBaseVersion });
        }
        return yield* writeCard({ ...input, slot: slotOf(author, idempotencyKey), fingerprint });
      });
    };

    const revertLocked = (input: RevertCardInput): Effect.Effect<CardRecord | null, ConflictError | InternalError> => {
      const current = state.cardsById.get(input.cardId);
      if (current === undefined) return Effect.succeed(null);
      const fingerprint = fingerprintOf(["revert", input.cardId, input.targetSha]);
      return Effect.gen(function* () {
        const prior = yield* replay(input.author, input.idempotencyKey, fingerprint);
        if (prior !== null) return prior;
        const content = yield* showFile(input.targetSha, cardPath(current));
        if (content === null) return null;
        return yield* writeCard({
          ...current,
          content,
          frame: undefined,
          edges: undefined,
          message: `revert ${input.cardId} to ${input.targetSha}`,
          author: input.author,
          slot: slotOf(input.author, input.idempotencyKey),
          fingerprint,
        });
      });
    };

    const placeLocked = (
      id: CardId,
      patch: PatchFrameRequest,
      author: InstanceId,
    ): Effect.Effect<CardRecord | null, InternalError> => {
      const current = state.cardsById.get(id);
      if (current === undefined) return Effect.succeed(null);
      const { edges, ...framePatch } = patch;
      const seq = state.board.seq + 1;
      const { content, ...storedCurrent } = current;
      // An explicit height is a manual one: it locks the card out of auto-fit unless the patch says otherwise.
      const lock =
        framePatch.h !== undefined && framePatch.heightMode === undefined ? { heightMode: "fixed" as const } : {};
      const frame = { ...current.frame, ...framePatch, ...lock };
      const card: StoredCard = { ...storedCurrent, frame, seq, author };
      const record = toRecord(card, content);
      const cardsById = upsertMap(state.cardsById, id, record);
      const board: BoardFile = {
        ...state.board,
        seq,
        cards: upsertCard(state.board.cards, card),
        edges: replaceIncomingEdges(state.board.edges, id, edges),
      };
      return commit(
        { board, contents: state.contents, cardsById, marksById: state.marksById },
        `place ${id}`,
        author,
      ).pipe(Effect.as(record));
    };

    const syncAutoFitLocked = (
      id: CardId,
      height: number | undefined,
    ): Effect.Effect<{ readonly card: CardRecord; readonly changed: boolean } | null, InternalError> => {
      const current = state.cardsById.get(id);
      if (current === undefined) return Effect.succeed(null);
      const h = height === undefined ? current.frame.h : clampAutoHeight(current.kind, height);
      if (current.frame.heightMode !== "auto" || Math.abs(h - current.frame.h) < AUTOFIT_HYSTERESIS_PX) {
        return Effect.succeed({ card: current, changed: false });
      }
      const seq = state.board.seq + 1;
      const { content, ...storedCurrent } = current;
      const card: StoredCard = { ...storedCurrent, frame: { ...current.frame, h }, seq };
      const record = toRecord(card, content);
      const board: BoardFile = { ...state.board, seq, cards: upsertCard(state.board.cards, card) };
      return Effect.tryPromise({
        try: () => writeJsonPretty(boardDir, boardPath, board),
        catch: internal("cannot write board.json"),
      }).pipe(
        Effect.map(() => {
          state = { ...state, board, cardsById: upsertMap(state.cardsById, id, record) };
          cachedSnapshot = null;
          return { card: record, changed: true };
        }),
      );
    };

    const deleteLocked = (
      id: CardId,
      author: InstanceId,
    ): Effect.Effect<{ readonly deleted: boolean; readonly seq: number }, InternalError> => {
      const current = state.cardsById.get(id);
      if (current === undefined) return Effect.succeed({ deleted: false, seq: state.board.seq });
      const seq = state.board.seq + 1;
      const contents = new Map(state.contents);
      contents.delete(id);
      const cardsById = new Map(state.cardsById);
      cardsById.delete(id);
      const board: BoardFile = {
        ...state.board,
        seq,
        cards: state.board.cards.filter((c) => c.id !== id),
        edges: state.board.edges.filter((e) => e.from !== id && e.to !== id),
      };
      const delta: CommitDelta = {
        board,
        contents,
        cardsById,
        marksById: state.marksById,
        removedPaths: [cardPath(current)],
      };
      return commit(delta, `delete ${id}\n\nDesk-Card: ${id}`, author).pipe(
        Effect.tap(() => Effect.sync(() => historyCache.delete(id))),
        Effect.as({ deleted: true, seq }),
      );
    };

    const createMarkLocked = (mark: Omit<MarkRecord, "id" | "seq">): Effect.Effect<MarkRecord, InternalError> => {
      const markCounter = state.board.markCounter + 1;
      const seq = state.board.seq + 1;
      const saved: MarkRecord = { ...mark, id: decodeMarkId(`m${markCounter}`), seq };
      const marksById = new Map(state.marksById).set(saved.id, saved);
      const board: BoardFile = {
        ...state.board,
        seq,
        markCounter,
        marks: [...state.board.marks, saved],
      };
      return commit(
        { board, contents: state.contents, cardsById: state.cardsById, marksById },
        `mark ${saved.id}`,
        mark.author,
      ).pipe(Effect.as(saved));
    };

    const saveMarkLocked = (mark: Omit<MarkRecord, "seq">): Effect.Effect<MarkRecord, InternalError> => {
      const seq = state.board.seq + 1;
      const saved: MarkRecord = { ...mark, seq };
      const marksById = new Map(state.marksById).set(saved.id, saved);
      const board: BoardFile = {
        ...state.board,
        seq,
        marks: [...state.board.marks.filter((m) => m.id !== mark.id), saved],
      };
      return commit(
        { board, contents: state.contents, cardsById: state.cardsById, marksById },
        `mark ${mark.id}`,
        mark.author,
      ).pipe(Effect.as(saved));
    };

    const submitMarksLocked = (
      ids: ReadonlyArray<MarkId>,
      submittedAt: string,
      author: InstanceId,
    ): Effect.Effect<number, InternalError> => {
      const seq = state.board.seq + 1;
      const target = new Set(ids);
      const marks = state.board.marks.map((mark) => (target.has(mark.id) ? { ...mark, submittedAt } : mark));
      const board: BoardFile = { ...state.board, seq, marks };
      return commit(
        { board, contents: state.contents, cardsById: state.cardsById, marksById: buildMarksIndex(marks) },
        `submit review (${ids.length})`,
        author,
      ).pipe(Effect.as(seq));
    };

    const nextMarkIdLocked = Effect.suspend(() => {
      const markCounter = state.board.markCounter + 1;
      const board: BoardFile = { ...state.board, markCounter };
      return Effect.tryPromise({
        try: async () => {
          await writeJsonPretty(boardDir, boardPath, board);
          state = { ...state, board };
          return decodeMarkId(`m${markCounter}`);
        },
        catch: internal("cannot persist mark counter"),
      });
    });

    const unchangedBoardDelta = (board: BoardFile): CommitDelta => ({
      board,
      contents: state.contents,
      cardsById: state.cardsById,
      marksById: state.marksById,
    });

    const setPaletteLocked = (palette: Palette, author: InstanceId): Effect.Effect<number, InternalError> => {
      const seq = state.board.seq + 1;
      return commit(unchangedBoardDelta({ ...state.board, seq, palette }), `palette ${palette}`, author).pipe(
        Effect.as(seq),
      );
    };

    const setEdgeLocked = (edge: EdgeChange, connect: boolean, author: InstanceId) => {
      const edges = toggledEdges(state.board.edges, edge, connect);
      if (edges === null) return Effect.succeed({ edges: state.board.edges, seq: state.board.seq });
      const seq = state.board.seq + 1;
      const verb = connect ? "connect" : "disconnect";
      return commit(
        unchangedBoardDelta({ ...state.board, seq, edges }),
        `${verb} ${edge.from} -> ${edge.to}`,
        author,
      ).pipe(Effect.as({ edges, seq }));
    };

    const setAgentPrimitivesLocked = (agentPrimitives: ReadonlyArray<AgentPrimitive>, author: InstanceId) => {
      const seq = state.board.seq + 1;
      return commit(unchangedBoardDelta({ ...state.board, seq, agentPrimitives }), "canvas draw", author).pipe(
        Effect.as(seq),
      );
    };

    const setHumanCanvasLocked = (
      canvasShapes: ReadonlyArray<CanvasShape>,
      canvasFrames: ReadonlyArray<CanvasFrame>,
      author: InstanceId,
    ) => {
      const seq = state.board.seq + 1;
      return commit(unchangedBoardDelta({ ...state.board, seq, canvasShapes, canvasFrames }), "canvas", author).pipe(
        Effect.as(seq),
      );
    };

    const history = (id: CardId, limit: number): Effect.Effect<ReadonlyArray<CardRevision> | null, InternalError> => {
      const card = state.cardsById.get(id);
      if (card === undefined) return Effect.succeed(null);
      const key = `${card.rev}:${card.kind}`;
      const cached = historyCache.get(id);
      if (cached !== undefined && cached.key === key && (cached.complete || cached.limit >= limit)) {
        return Effect.succeed(cached.revisions.length <= limit ? cached.revisions : cached.revisions.slice(0, limit));
      }
      return git("log", `-n${limit}`, "--format=%H%x1f%an%x1f%aI%x1f%s%x1f%b%x1e", "--", cardPath(card)).pipe(
        Effect.map((out) => {
          const revisions = out.split("\u001e").flatMap(parseRevision);
          historyCache.set(id, { key, limit, complete: revisions.length < limit, revisions });
          return revisions;
        }),
      );
    };

    const contentAt = (id: CardId, sha: string): Effect.Effect<string | null> => {
      const card = state.cardsById.get(id);
      return card === undefined ? Effect.succeed(null) : showFile(sha, cardPath(card));
    };

    const boardHistory = (limit: number): Effect.Effect<ReadonlyArray<BoardSnapshotSummary>, InternalError> => {
      const head = state.head;
      if (head === null) return Effect.succeed([]);
      return git("log", `-n${limit}`, BOARD_LOG_FORMAT, "--").pipe(
        Effect.map((out) => out.split("\n").flatMap(parseBoardCommit(head))),
      );
    };

    /** Full SHA of `targetSha` when it names a commit reachable from HEAD, else `null`. */
    const resolveAncestor = (targetSha: string): Effect.Effect<string | null> => {
      if (!isValidGitSha(targetSha)) return Effect.succeed(null);
      return git("rev-parse", "--verify", "-q", "--end-of-options", `${targetSha}^{commit}`).pipe(
        Effect.map((out) => out.trim()),
        Effect.tap((sha) => git("merge-base", "--is-ancestor", sha, "HEAD")),
        Effect.orElseSucceed(() => null),
      );
    };

    /** `board.json` and every card file it lists, as committed at `sha`, batched into one `cat-file` spawn. */
    const readSnapshotAt = (sha: string) =>
      Effect.gen(function* () {
        const text = yield* git("show", "--end-of-options", `${sha}:board.json`);
        const board = yield* Effect.try({
          try: () => decodeBoardFile(text),
          catch: internal("cannot decode board.json"),
        });
        if (board.cards.length === 0) return { board, files: [] as const };
        const specs = board.cards.map((card) => `${sha}:${cardPath(card)}`);
        const bodies = yield* Effect.tryPromise({
          try: () => readGitBlobsBatch(boardDir, specs),
          catch: internal("git cat-file failed"),
        });
        const files: Array<{ readonly card: StoredCard; readonly content: string }> = [];
        for (const [i, card] of board.cards.entries()) {
          const content = bodies[i];
          if (content !== undefined) files.push({ card, content });
        }
        return { board, files };
      });

    /** The snapshot as a forward delta: `seq` and the mark counter never move backwards. */
    const restoreDelta = (
      restored: BoardFile,
      files: ReadonlyArray<{ readonly card: StoredCard; readonly content: string }>,
    ): CommitDelta => {
      const board: BoardFile = {
        ...restored,
        seq: state.board.seq + 1,
        markCounter: Math.max(restored.markCounter, state.board.markCounter),
      };
      const contents = new Map(files.map(({ card, content }) => [card.id, content]));
      const kept = new Set(board.cards.map(cardPath));
      const writtenCards = files.flatMap(({ card, content }) => {
        const current = state.cardsById.get(card.id);
        return current !== undefined && current.kind === card.kind && current.content === content
          ? []
          : [{ path: cardPath(card), content }];
      });
      return {
        board,
        contents,
        cardsById: buildCardsIndex(board.cards, contents),
        marksById: buildMarksIndex(board.marks),
        writtenCards,
        removedPaths: state.board.cards.map(cardPath).filter((path) => !kept.has(path)),
      };
    };

    const restoreLocked = (targetSha: string, author: InstanceId) =>
      Effect.gen(function* () {
        const from = yield* resolveAncestor(targetSha);
        if (from === null) return null;
        const { board, files } = yield* readSnapshotAt(from);
        const delta = restoreDelta(board, files);
        // Card history needs no reset: the restore commit carries no `Desk-Rev` trailer, so no card log changes.
        const sha = yield* commit(delta, `restore snapshot ${from.slice(0, 7)}`, author);
        return { sha, seq: delta.board.seq, restoredFrom: from };
      });

    const updateTraceLocked = (update: (current: ReadonlyArray<TraceStep>) => ReadonlyArray<TraceStep>) => {
      const next = update(trace);
      return Effect.tryPromise({
        try: () => writeJsonCompact(boardDir, tracePath, next),
        catch: internal("cannot write trace.json"),
      }).pipe(
        Effect.map(() => {
          trace = next;
          return next;
        }),
      );
    };

    const snapshot = (): BoardState => {
      if (cachedSnapshot !== null) return cachedSnapshot;
      cachedSnapshot = {
        head: state.head,
        seq: state.board.seq,
        palette: state.board.palette,
        cards: [...state.cardsById.values()],
        marks: state.board.marks,
        edges: state.board.edges,
        agentPrimitives: state.board.agentPrimitives ?? [],
        canvasShapes: state.board.canvasShapes ?? [],
        canvasFrames: state.board.canvasFrames ?? [],
      };
      return cachedSnapshot;
    };

    return {
      /** Lock-free read of the latest committed state; never blocks behind an in-flight git commit. */
      snapshot: () => Effect.sync(snapshot),
      getCard: (id) => Effect.sync(() => state.cardsById.get(id) ?? null),
      commitCard: (input) => serialized(Effect.suspend(() => commitCardLocked(input))),
      placeCard: (id, patch, author) => serialized(Effect.suspend(() => placeLocked(id, patch, author))),
      syncAutoFitHeight: (id, height) => serialized(Effect.suspend(() => syncAutoFitLocked(id, height))),
      deleteCard: (id, author) => serialized(Effect.suspend(() => deleteLocked(id, author))),
      history: (id, limit) => Effect.suspend(() => history(id, limit)),
      contentAt: (id, sha) => Effect.suspend(() => contentAt(id, sha)),
      revertCard: (input) => serialized(Effect.suspend(() => revertLocked(input))),
      boardHistory: (limit) => serialized(Effect.suspend(() => boardHistory(limit))),
      restoreBoard: (targetSha, author) => serialized(Effect.suspend(() => restoreLocked(targetSha, author))),
      createMark: (mark) => serialized(Effect.suspend(() => createMarkLocked(mark))),
      saveMark: (mark) => serialized(Effect.suspend(() => saveMarkLocked(mark))),
      submitMarks: (ids, submittedAt, author) =>
        serialized(Effect.suspend(() => submitMarksLocked(ids, submittedAt, author))),
      getMark: (id: MarkId) => Effect.sync(() => state.marksById.get(id) ?? null),
      nextMarkId: () => serialized(nextMarkIdLocked),
      setPalette: (palette, author) => serialized(Effect.suspend(() => setPaletteLocked(palette, author))),
      setEdge: (edge, connect, author) => serialized(Effect.suspend(() => setEdgeLocked(edge, connect, author))),
      setAgentPrimitives: (primitives, author) =>
        serialized(Effect.suspend(() => setAgentPrimitivesLocked(primitives, author))),
      setHumanCanvas: (ink, frames, author) =>
        serialized(Effect.suspend(() => setHumanCanvasLocked(ink, frames, author))),
      readTrace: () => Effect.sync(() => trace),
      updateTrace: (update) => serialized(Effect.suspend(() => updateTraceLocked(update))),
    } satisfies GitBoardStoreShape;
  });

export const GitBoardStoreLayer = (boardDir: string): Layer.Layer<GitBoardStore, InternalError> =>
  Layer.effect(GitBoardStore, makeGitBoardStore(boardDir));
