import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect, Layer, Option, Schema, Semaphore } from "effect";
import type { CardRevision, PatchFrameRequest } from "../../domain/api.ts";
import {
  BaseVersion,
  CardId,
  CardKind,
  Edge,
  Frame,
  InstanceId,
  MarkRecord,
  Palette,
  Seq,
  baseVersionOf,
  cardExtensionForKind,
  parseInstanceId,
  type BoardState,
  type CardRecord,
  type MarkId,
} from "../../domain/board.ts";
import { ConflictError, InternalError } from "../../ports/errors.ts";
import {
  GitBoardStore,
  type CommitCardInput,
  type GitBoardStoreShape,
  type RevertCardInput,
} from "../../ports/git-store.ts";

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
});
type StoredCard = typeof StoredCard.Type;

const BoardFile = Schema.Struct({
  seq: Seq,
  palette: Palette,
  markCounter: Schema.Int,
  cards: Schema.Array(StoredCard),
  edges: Schema.Array(Edge),
  marks: Schema.Array(MarkRecord),
});
type BoardFile = typeof BoardFile.Type;

/** Replay record: the card as committed by `sha`; content is re-read from git on replay. */
const IdempotencyEntry = Schema.Struct({ fingerprint: Schema.String, sha: Schema.String, card: StoredCard });
type IdempotencyEntry = typeof IdempotencyEntry.Type;

const IdempotencyFile = Schema.Record(Schema.String, IdempotencyEntry);
type IdempotencyFile = typeof IdempotencyFile.Type;

const EMPTY_BOARD: BoardFile = { seq: 0, palette: "night", markCounter: 0, cards: [], edges: [], marks: [] };
const DEFAULT_FRAME: Frame = { x: 0, y: 0, w: 640, h: 480, zIndex: 0 };
/** Side files that never belong in board history. */
const GITIGNORE = ["idempotency.json", "auth.json", "cursors.json", "events.ndjson", "*.tmp", ""].join("\n");

interface StoreState {
  readonly head: string | null;
  readonly board: BoardFile;
  readonly contents: ReadonlyMap<string, string>;
  readonly idempotency: IdempotencyFile;
}

const internal = (message: string) => (cause: unknown) => new InternalError({ message, cause });

const cardPath = (card: Pick<StoredCard, "id" | "kind">): string =>
  `cards/${card.id}.${cardExtensionForKind(card.kind)}`;

const writeAtomic = (path: string, text: string): void => {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
};

const writeJson = (path: string, value: unknown): void => writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);

const readJsonFile = <S extends Schema.Top & { readonly DecodingServices: never }>(
  path: string,
  schema: S,
  fallback: S["Type"],
): S["Type"] =>
  existsSync(path) ? Schema.decodeUnknownSync(Schema.fromJsonString(schema))(readFileSync(path, "utf8")) : fallback;

const fingerprintOf = (payload: unknown): string => createHash("sha256").update(JSON.stringify(payload)).digest("hex");

const slotOf = (author: string, key: string): string => `${author}\u0000${key}`;

const toRecord = (card: StoredCard, content: string): CardRecord => ({ ...card, content });

const nowIso = (): string => new Date().toISOString();

const singleLine = (text: string): string => text.replace(/\s+/g, " ").trim() || "update";

const replaceEdges = (
  edges: ReadonlyArray<Edge>,
  id: CardId,
  next: ReadonlyArray<Edge> | undefined,
): ReadonlyArray<Edge> => (next === undefined ? edges : [...edges.filter((e) => e.to !== id), ...next]);

const upsertCard = (cards: ReadonlyArray<StoredCard>, card: StoredCard): ReadonlyArray<StoredCard> => [
  ...cards.filter((c) => c.id !== card.id),
  card,
];

const REVISION_RE = /^Desk-Rev: (\d+)$/m;
const BASE_VERSION_RE = /^Desk-Base-Version: (\S+)$/m;
const decodeBaseVersion = Schema.decodeUnknownOption(BaseVersion);

const parseRevision = (record: string): ReadonlyArray<CardRevision> => {
  const [sha = "", authorRaw = "", at = "", message = "", body = ""] = record.trim().split("\u001f");
  const author = parseInstanceId(authorRaw);
  const rev = Number(REVISION_RE.exec(body)?.[1] ?? Number.NaN);
  const baseVersion = Option.getOrNull(decodeBaseVersion(BASE_VERSION_RE.exec(body)?.[1]));
  if (author === null || baseVersion === null || !Number.isInteger(rev)) return [];
  return [{ sha, rev, label: `v${rev}`, baseVersion, author, message, at }];
};

/** Local git working tree at `boardDir`: card bodies in `cards/`, layout in `board.json`, one commit per mutation. */
export const makeGitBoardStore = (boardDir: string): Effect.Effect<GitBoardStoreShape, InternalError> =>
  Effect.gen(function* () {
    const boardPath = join(boardDir, "board.json");
    const idempotencyPath = join(boardDir, "idempotency.json");

    const git = (...args: ReadonlyArray<string>): Effect.Effect<string, InternalError> =>
      Effect.tryPromise({
        try: async () =>
          (
            await execFileAsync(
              "git",
              ["-C", boardDir, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
              { maxBuffer: 64 * 1024 * 1024 },
            )
          ).stdout,
        catch: internal(`git ${args[0] ?? ""} failed`),
      });

    const initRepo = Effect.gen(function* () {
      yield* Effect.try({
        try: () => mkdirSync(join(boardDir, "cards"), { recursive: true }),
        catch: internal("cannot create board directory"),
      });
      if (existsSync(join(boardDir, ".git"))) return;
      yield* git("init", "-q");
      yield* git("config", "user.name", "desk");
      yield* git("config", "user.email", "desk@localhost");
      yield* Effect.try({
        try: () => writeAtomic(join(boardDir, ".gitignore"), GITIGNORE),
        catch: internal("cannot write .gitignore"),
      });
    });
    yield* initRepo;

    const head = yield* git("rev-parse", "--verify", "-q", "HEAD").pipe(
      Effect.map((out) => out.trim() || null),
      Effect.orElseSucceed(() => null),
    );
    let state: StoreState = yield* Effect.try({
      try: () => {
        const board = readJsonFile(boardPath, BoardFile, EMPTY_BOARD);
        const contents = new Map(
          board.cards.map((card) => [card.id, readFileSync(join(boardDir, cardPath(card)), "utf8")]),
        );
        return { head, board, contents, idempotency: readJsonFile(idempotencyPath, IdempotencyFile, {}) };
      },
      catch: internal("cannot load board state"),
    });
    const lock = yield* Semaphore.make(1);
    const serialized = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> => lock.withPermits(1)(effect);

    const findCard = (id: CardId): StoredCard | undefined => state.board.cards.find((c) => c.id === id);

    /** Writes the next board + card files, commits everything, and swaps in-memory state on success. */
    const commit = (
      next: Pick<StoreState, "board" | "contents">,
      message: string,
      author: InstanceId,
      removedPaths: ReadonlyArray<string> = [],
    ): Effect.Effect<string, InternalError> =>
      Effect.gen(function* () {
        yield* Effect.try({
          try: () => {
            for (const path of removedPaths) rmSync(join(boardDir, path), { force: true });
            for (const card of next.board.cards) {
              const content = next.contents.get(card.id) ?? "";
              if (content !== state.contents.get(card.id)) writeAtomic(join(boardDir, cardPath(card)), content);
            }
            writeJson(boardPath, next.board);
          },
          catch: internal("cannot write board files"),
        });
        yield* git("add", "-A");
        yield* git("commit", "-q", "--no-verify", "--allow-empty", `--author=${author} <${author}>`, "-m", message);
        const sha = (yield* git("rev-parse", "HEAD")).trim();
        state = { ...state, ...next, head: sha };
        return sha;
      });

    const showFile = (sha: string, path: string): Effect.Effect<string | null> =>
      git("show", `${sha}:${path}`).pipe(Effect.orElseSucceed(() => null));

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
            currentBaseVersion: findCard(prior.card.id)?.baseVersion ?? null,
          }),
        );
      }
      return git("show", `${prior.sha}:${cardPath(prior.card)}`).pipe(
        Effect.map((content) => toRecord(prior.card, content)),
      );
    };

    interface WriteCard {
      readonly id: CardId;
      readonly kind: CardKind;
      readonly title: string;
      readonly content: string;
      readonly frame: Frame | undefined;
      readonly edges: ReadonlyArray<Edge> | undefined;
      readonly message: string;
      readonly author: InstanceId;
      readonly slot: string;
      readonly fingerprint: string;
    }

    const writeCard = (input: WriteCard): Effect.Effect<CardRecord, InternalError> => {
      const current = findCard(input.id);
      const seq = state.board.seq + 1;
      const card: StoredCard = {
        id: input.id,
        kind: input.kind,
        title: input.title,
        frame: input.frame ?? current?.frame ?? DEFAULT_FRAME,
        baseVersion: baseVersionOf(input.content),
        rev: (current?.rev ?? 0) + 1,
        seq,
        author: input.author,
        updatedAt: nowIso(),
      };
      const contents = new Map(state.contents).set(card.id, input.content);
      const board: BoardFile = {
        ...state.board,
        seq,
        cards: upsertCard(state.board.cards, card),
        edges: replaceEdges(state.board.edges, card.id, input.edges),
      };
      const staleKindPath = current !== undefined && current.kind !== card.kind ? [cardPath(current)] : [];
      const trailers = `Desk-Card: ${card.id}\nDesk-Rev: ${card.rev}\nDesk-Base-Version: ${card.baseVersion}`;
      return Effect.gen(function* () {
        const sha = yield* commit(
          { board, contents },
          `${singleLine(input.message)}\n\n${trailers}`,
          input.author,
          staleKindPath,
        );
        const idempotency = { ...state.idempotency, [input.slot]: { fingerprint: input.fingerprint, sha, card } };
        yield* Effect.try({
          try: () => writeJson(idempotencyPath, idempotency),
          catch: internal("cannot write idempotency.json"),
        });
        state = { ...state, idempotency };
        return toRecord(card, input.content);
      });
    };

    const commitCardLocked = (input: CommitCardInput): Effect.Effect<CardRecord, ConflictError | InternalError> => {
      const { author, idempotencyKey, ...payload } = input;
      const fingerprint = fingerprintOf(["commit", payload]);
      return Effect.gen(function* () {
        const prior = yield* replay(author, idempotencyKey, fingerprint);
        if (prior !== null) return prior;
        const currentBaseVersion = findCard(input.id)?.baseVersion ?? null;
        if (currentBaseVersion !== input.baseVersion) {
          const message = input.baseVersion === null ? "card already exists" : "stale baseVersion";
          return yield* new ConflictError({ message, currentBaseVersion });
        }
        return yield* writeCard({ ...input, slot: slotOf(author, idempotencyKey), fingerprint });
      });
    };

    const revertLocked = (input: RevertCardInput): Effect.Effect<CardRecord | null, ConflictError | InternalError> => {
      const current = findCard(input.cardId);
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
      const current = findCard(id);
      if (current === undefined) return Effect.succeed(null);
      const { edges, ...framePatch } = patch;
      const seq = state.board.seq + 1;
      const card: StoredCard = { ...current, frame: { ...current.frame, ...framePatch }, seq, author };
      const board: BoardFile = {
        ...state.board,
        seq,
        cards: upsertCard(state.board.cards, card),
        edges: replaceEdges(state.board.edges, id, edges),
      };
      return commit({ board, contents: state.contents }, `place ${id}`, author).pipe(
        Effect.as(toRecord(card, state.contents.get(id) ?? "")),
      );
    };

    const saveMarkLocked = (mark: Omit<MarkRecord, "seq">): Effect.Effect<MarkRecord, InternalError> => {
      const seq = state.board.seq + 1;
      const saved: MarkRecord = { ...mark, seq };
      const board: BoardFile = {
        ...state.board,
        seq,
        marks: [...state.board.marks.filter((m) => m.id !== mark.id), saved],
      };
      return commit({ board, contents: state.contents }, `mark ${mark.id}`, mark.author).pipe(Effect.as(saved));
    };

    const nextMarkIdLocked = Effect.suspend(() => {
      const markCounter = state.board.markCounter + 1;
      const board: BoardFile = { ...state.board, markCounter };
      return Effect.try({
        try: () => {
          writeJson(boardPath, board);
          state = { ...state, board };
          return Schema.decodeSync(MarkRecord.fields.id)(`m${markCounter}`);
        },
        catch: internal("cannot persist mark counter"),
      });
    });

    const setPaletteLocked = (palette: Palette, author: InstanceId): Effect.Effect<number, InternalError> => {
      const seq = state.board.seq + 1;
      const board: BoardFile = { ...state.board, seq, palette };
      return commit({ board, contents: state.contents }, `palette ${palette}`, author).pipe(Effect.as(seq));
    };

    const history = (id: CardId, limit: number): Effect.Effect<ReadonlyArray<CardRevision> | null, InternalError> => {
      const card = findCard(id);
      if (card === undefined) return Effect.succeed(null);
      return git("log", `-n${limit}`, "--format=%H%x1f%an%x1f%aI%x1f%s%x1f%b%x1e", "--", cardPath(card)).pipe(
        Effect.map((out) => out.split("\u001e").flatMap(parseRevision)),
      );
    };

    const snapshot = (): BoardState => ({
      head: state.head,
      seq: state.board.seq,
      palette: state.board.palette,
      cards: state.board.cards.map((card) => toRecord(card, state.contents.get(card.id) ?? "")),
      marks: state.board.marks,
      edges: state.board.edges,
    });

    return {
      snapshot: () => Effect.sync(snapshot),
      getCard: (id) =>
        Effect.sync(() => {
          const card = findCard(id);
          return card === undefined ? null : toRecord(card, state.contents.get(id) ?? "");
        }),
      commitCard: (input) => serialized(Effect.suspend(() => commitCardLocked(input))),
      placeCard: (id, patch, author) => serialized(Effect.suspend(() => placeLocked(id, patch, author))),
      history: (id, limit) => Effect.suspend(() => history(id, limit)),
      revertCard: (input) => serialized(Effect.suspend(() => revertLocked(input))),
      saveMark: (mark) => serialized(Effect.suspend(() => saveMarkLocked(mark))),
      getMark: (id: MarkId) => Effect.sync(() => state.board.marks.find((m) => m.id === id) ?? null),
      nextMarkId: () => serialized(nextMarkIdLocked),
      setPalette: (palette, author) => serialized(Effect.suspend(() => setPaletteLocked(palette, author))),
    } satisfies GitBoardStoreShape;
  });

export const GitBoardStoreLayer = (boardDir: string): Layer.Layer<GitBoardStore, InternalError> =>
  Layer.effect(GitBoardStore, makeGitBoardStore(boardDir));
