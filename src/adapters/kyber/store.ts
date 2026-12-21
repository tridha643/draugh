import { createHash, randomBytes } from "node:crypto";
import { Effect, Layer, Result, Schema } from "effect";
import type { Sql } from "postgres";
import type { CardRevision } from "../../domain/api.ts";
import {
  baseVersionOf,
  isRetryOf,
  replaceIncomingEdges,
  resolveCardKits,
  resolveCardMeta,
  resolveCardTitle,
  toggledEdges,
  validateTreeEdgeAdditions,
  MarkRecord,
  type BaseVersion,
  type BoardState,
  type BoardSummary,
  type CardId,
  type CardRecord,
  type Edge,
  type InstanceId,
  type Palette,
} from "../../domain/board.ts";
import { detachRemovedTargets } from "../../domain/mark-targets.ts";
import type { Scene } from "../../domain/placement.ts";
import { AUTOFIT_HYSTERESIS_PX, clampAutoHeight, resolveFrame } from "../../domain/sizing.ts";
import { parseTraceContent, type TraceStep } from "../../domain/trace.ts";
import type { BoardSnapshotSummary } from "../../domain/views.ts";
import {
  BadRequestError,
  type PayloadTooLargeError,
  ConflictError,
  InternalError,
  NotFoundError,
} from "../../ports/errors.ts";
import {
  BoardStore,
  type MutationEvent,
  type BoardStoreShape,
  type CommitCardInput,
  type EdgeUpdate,
} from "../../ports/board-store.ts";
import { boardKey } from "./database.ts";
import { initializeBoard } from "./import.ts";
import {
  decodeBoardFile,
  decodeRetries,
  loadCard,
  loadCards,
  saveBody,
  saveRevision,
  putIdempotencyEntry,
  type BoardFile,
  type IdempotencyFile,
  type StoredCard,
} from "./records.ts";

export const isValidSha = (sha: string) => /^[0-9a-f]{7,40}$/.test(sha);
const decodeMarks = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(MarkRecord)));
const decodeMarkId = Schema.decodeSync(MarkRecord.fields.id);
const query = <A>(fn: () => Promise<A>) =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) => new InternalError({ message: "Board database operation failed", cause }),
  });
const findCard = (state: BoardFile, id: CardId) => state.cards.find((c) => c.id === id);
const upsert = (state: BoardFile, card: StoredCard) => [...state.cards.filter((c) => c.id !== card.id), card];

const revisionAt = async (sql: Sql, key: string, sha: string) => {
  if (!isValidSha(sha)) return;
  const matches = await sql<
    { state: string; sha: string }[]
  >`select state,sha from draugh_history where board=${key} and sha like ${sha + "%"} limit 2`;
  const row = matches[0];
  return row && matches.length === 1 ? { board: decodeBoardFile(row.state), sha: row.sha } : null;
};
const contentAt = async (sql: Sql, key: string, current: StoredCard, sha: string) => {
  const snapshot = await revisionAt(sql, key, sha);
  const card = snapshot && findCard(snapshot.board, current.id);
  if (!card || card.kind !== current.kind) return null;
  return (await loadCards(sql, key, [card]))[0]?.content ?? null;
};
const detach = (before: BoardFile, after: BoardFile): BoardFile => {
  const freed = new Map(detachRemovedTargets(before, after, after.marks).map((m) => [m.id, { ...m, seq: after.seq }]));
  return { ...after, marks: after.marks.map((m) => freed.get(m.id) ?? m) };
};

/** Returned instead of a result to fail the mutation with `error`. */
class Refusal<E> {
  readonly error: E;
  constructor(error: E) {
    this.error = error;
  }
}

interface Replay {
  retries: IdempotencyFile;
  slot: string;
  fingerprint: string;
}

interface Row {
  head: string | null;
  state: string;
  retries: string;
}
const transaction = (tx: Sql, key: string, row: Row) => {
  const board = decodeBoardFile(row.state);
  const seq = board.seq + 1;
  const save = async (next: BoardFile, head = row.head, retries?: IdempotencyFile) => {
    const replay = retries ? tx`, retries=${JSON.stringify(retries)}` : tx``;
    await tx`update draugh_boards set state=${JSON.stringify(next)},seq=${next.seq},head=${head}${replay} where board=${key}`;
  };
  const commit = async (
    changes: Partial<BoardFile>,
    message: string,
    author: InstanceId,
    write?: Replay & { card: StoredCard },
  ) => {
    const next = detach(board, { ...board, ...changes, seq });
    const sha = randomBytes(20).toString("hex");
    await saveRevision(tx, key, next, sha, author, message, new Date().toISOString(), write?.card);
    const retries =
      write &&
      putIdempotencyEntry(write.retries, write.slot, { fingerprint: write.fingerprint, sha, card: write.card });
    await save(next, sha, retries);
    return sha;
  };
  return { tx, key, board, seq, commit, save, retries: row.retries };
};
type Mutation = ReturnType<typeof transaction>;

const sceneOf = (board: BoardFile): Scene => ({
  canvasShapes: [],
  canvasFrames: [],
  agentPrimitives: [],
  ...board,
});

const revisionFrame = (board: BoardFile, input: CommitCardInput, current?: StoredCard) =>
  input.frame ??
  current?.frame ??
  input.placement?.(sceneOf(board)) ??
  resolveFrame(input.kind, input.content, undefined);

const createRevision = ({ board, seq }: Mutation, input: CommitCardInput, current?: StoredCard): StoredCard => {
  const { id, kind, content, author } = input;
  const kits = resolveCardKits(kind, input.kits, current?.kits);
  const meta = resolveCardMeta(kind, input.meta, current?.meta);
  return {
    id,
    kind,
    title: resolveCardTitle(id, input.title, current?.title),
    seq,
    author,
    baseVersion: baseVersionOf(content),
    rev: (current?.rev ?? 0) + 1,
    updatedAt: new Date().toISOString(),
    frame: revisionFrame(board, input, current),
    ...(kits === undefined ? {} : { kits }),
    ...(meta === undefined ? {} : { meta }),
  };
};

/** Refuses edges that would give a card a second parent or close a cycle. */
const checkTree = (base: ReadonlyArray<Edge>, added: ReadonlyArray<Pick<Edge, "from" | "to">>) => {
  const violation = validateTreeEdgeAdditions(base, added);
  return violation && new Refusal(new BadRequestError({ message: violation.message, issues: [violation.issue] }));
};

const checkIncoming = (edges: ReadonlyArray<Edge>, id: CardId, next: ReadonlyArray<Edge> = []) =>
  checkTree(
    edges.filter((e) => e.to !== id),
    next,
  );

/** Gives each card that a restore changes a new `seq` and `rev`, as any other write would. */
const restoredCards = async ({ tx, key, board, seq }: Mutation, cards: ReadonlyArray<StoredCard>) => {
  const rows = await tx<{ card: string; rev: number }[]>`
    select card,max(rev) rev from draugh_history where board=${key} and card is not null group by card`;
  const newest = new Map(rows.map((row) => [row.card, row.rev]));
  return cards.map((card) => {
    const current = findCard(board, card.id);
    if (current?.seq === card.seq) return card;
    return { ...card, seq, rev: Math.max(card.rev, current?.rev ?? 0, newest.get(card.id) ?? 0) + 1 };
  });
};

const withoutSent = ({ marks }: BoardFile, ids: ReadonlyArray<MarkRecord["id"]>) =>
  ids.filter((id) => !marks.some((m) => m.id === id && m.submittedAt));

const writeCard = async (m: Mutation, input: CommitCardInput, replay: Replay) => {
  const { key, board, tx } = m;
  const current = findCard(board, input.id);
  const currentBaseVersion = current?.baseVersion ?? null;
  if (currentBaseVersion !== input.baseVersion) {
    return new Refusal(
      new ConflictError({
        message: input.baseVersion === null ? "card already exists" : "stale baseVersion",
        currentBaseVersion,
      }),
    );
  }
  const broken = checkIncoming(board.edges, input.id, input.edges);
  if (broken) return broken;
  const card = createRevision(m, input, current);
  const edges = replaceIncomingEdges(board.edges, card.id, input.edges);
  await saveBody(tx, key, card.baseVersion, input.content);
  await m.commit(
    { cards: upsert(board, card), edges },
    input.message.replace(/\s+/g, " ").trim() || "update",
    input.author,
    { ...replay, card },
  );
  return { ...card, content: input.content };
};

const withReplay = async <A>(
  m: Mutation,
  author: InstanceId,
  idempotencyKey: string,
  payload: unknown,
  fresh: (replay: Replay) => Promise<A>,
) => {
  const slot = `${author}\u0000${idempotencyKey}`;
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const retries = decodeRetries(m.retries);
  const prior = retries[slot];
  if (!prior) return fresh({ retries, slot, fingerprint });
  if (prior.fingerprint !== fingerprint)
    return new Refusal(
      new ConflictError({
        message: "Idempotency-Key reused with a different payload",
        currentBaseVersion: findCard(m.board, prior.card.id)?.baseVersion ?? null,
      }),
    );
  const [card] = await loadCards(m.tx, m.key, [prior.card]);
  if (!card) throw new Error("Missing replay card");
  return card;
};

const refused = <A, E>(value: A | Refusal<E>): value is Refusal<E> => value instanceof Refusal;

interface Waiter<A> {
  readonly resolve: (value: A) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * Serializes reads into waves: the first caller starts immediately, and any callers arriving while it is in flight
 * share a single follow-up read that starts after the active wave settles so every caller sees earlier commits.
 */
const coalesceReads = <A>(read: () => Promise<A>): (() => Promise<A>) => {
  let running = false;
  let waiting: Array<Waiter<A>> = [];

  const runLoop = async (first: Array<Waiter<A>>) => {
    let current = first;
    while (current.length > 0) {
      try {
        const value = await read();
        for (const waiter of current) waiter.resolve(value);
      } catch (error) {
        for (const waiter of current) waiter.reject(error);
      }
      current = waiting;
      waiting = [];
    }
    running = false;
  };

  return () =>
    new Promise<A>((resolve, reject) => {
      const waiter: Waiter<A> = { resolve, reject };
      if (!running) {
        running = true;
        void runLoop([waiter]);
        return;
      }
      waiting.push(waiter);
    });
};

interface SnapshotEntry {
  readonly meta: BoardSummary;
  readonly loadedCards: Map<CardId, CardRecord>;
  readonly loadingCards: Map<CardId, Promise<CardRecord>>;
  full: BoardState | undefined;
  hydrating: Promise<BoardState> | undefined;
}

const carryLoadedCards = (
  cards: ReadonlyArray<StoredCard>,
  prior: SnapshotEntry | undefined,
): Map<CardId, CardRecord> => {
  const loaded = new Map<CardId, CardRecord>();
  const bodies = new Map<BaseVersion, string>();
  for (const card of prior?.loadedCards.values() ?? []) bodies.set(card.baseVersion, card.content);
  for (const card of cards) {
    const content = bodies.get(card.baseVersion);
    if (content !== undefined) loaded.set(card.id, { ...card, content });
  }
  return loaded;
};

const toBoardSummary = (head: string | null, state: BoardFile): BoardSummary => ({
  head,
  seq: state.seq,
  palette: state.palette,
  cards: state.cards,
  marks: state.marks,
  edges: state.edges,
  agentPrimitives: state.agentPrimitives ?? [],
  canvasShapes: state.canvasShapes ?? [],
  canvasFrames: state.canvasFrames ?? [],
});

const makeSnapshotReader = (sql: Sql, key: string) => {
  let cached: SnapshotEntry | undefined;

  const readEntry = coalesceReads(async (): Promise<SnapshotEntry> => {
    const prior = cached;
    const { seq, head } = prior?.meta ?? { seq: null, head: null };
    const [row] = await sql<
      { head: string | null; state: string | null }[]
    >`select head,case when seq is distinct from ${seq} or head is distinct from ${head} then state end as state from draugh_boards where board=${key}`;
    if (!row) {
      cached = undefined;
      throw new Error("Board deleted");
    }
    if (row.state === null && prior) return prior;
    const state = decodeBoardFile(row.state);
    const entry: SnapshotEntry = {
      meta: toBoardSummary(row.head, state),
      loadedCards: carryLoadedCards(state.cards, prior),
      loadingCards: new Map(),
      full: undefined,
      hydrating: undefined,
    };
    cached = entry;
    return entry;
  });

  const hydrateAll = (entry: SnapshotEntry): Promise<BoardState> => {
    if (entry.full !== undefined) return Promise.resolve(entry.full);
    if (entry.hydrating !== undefined) return entry.hydrating;
    const promise = loadCards(sql, key, entry.meta.cards, entry.loadedCards.values())
      .then((cards) => {
        for (const card of cards) entry.loadedCards.set(card.id, card);
        const state: BoardState = { ...entry.meta, cards };
        entry.full = state;
        return state;
      })
      .finally(() => {
        entry.hydrating = undefined;
      });
    entry.hydrating = promise;
    return promise;
  };

  const hydrateCard = (entry: SnapshotEntry, card: StoredCard): Promise<CardRecord> => {
    const existing = entry.loadedCards.get(card.id);
    if (existing !== undefined) return Promise.resolve(existing);
    const inflight = entry.loadingCards.get(card.id);
    if (inflight !== undefined) return inflight;
    const promise = loadCard(sql, key, card, entry.loadedCards.values())
      .then((loaded) => {
        entry.loadedCards.set(card.id, loaded);
        return loaded;
      })
      .finally(() => {
        entry.loadingCards.delete(card.id);
      });
    entry.loadingCards.set(card.id, promise);
    return promise;
  };

  const snapshotMeta = () => query(async () => (await readEntry()).meta);
  const snapshot = () => query(async () => hydrateAll(await readEntry()));
  const getCard = (id: CardId) =>
    query(async () => {
      const entry = await readEntry();
      const card = entry.meta.cards.find((c) => c.id === id);
      return card === undefined ? null : hydrateCard(entry, card);
    });
  const getCards = (ids: ReadonlyArray<CardId>) =>
    query(async () => {
      const entry = await readEntry();
      const requested = new Set(ids);
      const wanted = entry.meta.cards.filter((c) => requested.has(c.id));
      const loaded = await loadCards(sql, key, wanted, entry.loadedCards.values());
      for (const card of loaded) entry.loadedCards.set(card.id, card);
      return loaded;
    });

  return { snapshot, snapshotMeta, getCard, getCards };
};

const openBoard = (sql: Sql, key: string, closed?: AbortSignal): BoardStoreShape => {
  /** Call with the row locked: a write that outlives its Board must not land in a new Board with the same ID. */
  const requireOpen = () => {
    if (closed?.aborted) throw new Error("Board closed");
  };
  // Lock before reading the version precondition, including across independent CLI and server processes.
  const mutate = <A, E = never>(
    fn: (m: Mutation) => Promise<A | Refusal<E>>,
    eventOf?: MutationEvent<NoInfer<A>>,
  ): Effect.Effect<A, E | InternalError> =>
    query(async () => {
      const result = await sql.begin(async (tx) => {
        const [row] = await tx<Row[]>`select head,state,retries from draugh_boards where board=${key} for update`;
        if (!row) throw new Error("Board deleted");
        requireOpen();
        const mutation = transaction(tx, key, row);
        const value = await fn(mutation);
        if (eventOf && !refused(value)) {
          const event = eventOf(value, mutation.seq);
          if (event && event.seq === mutation.seq)
            await tx`insert into draugh_events(board,seq,event) values(${key},${event.seq},${JSON.stringify(event)})`;
        }
        return { value };
      });
      return result.value;
    }).pipe(Effect.flatMap((value) => (refused(value) ? Effect.fail(value.error) : Effect.succeed(value))));

  const { snapshot, snapshotMeta, getCard, getCards } = makeSnapshotReader(sql, key);
  const findCardMeta = (id: CardId) =>
    Effect.map(snapshotMeta(), (meta) => meta.cards.find((c) => c.id === id) ?? null);
  let cachedTrace: { readonly hash: string; readonly steps: ReadonlyArray<TraceStep> } | undefined;
  const readTraceRow = async (db: Sql) => {
    if (db !== sql) {
      const [row] = await db<{ trace: string }[]>`select trace from draugh_boards where board=${key} for update`;
      if (!row) throw new Error("Board deleted");
      return parseTraceContent(row.trace).steps;
    }
    const prior = cachedTrace;
    const priorHash = prior?.hash ?? null;
    const [row] = await sql<
      { trace: string | null; hash: string }[]
    >`select trace,hash from (select case when trace_hash is distinct from ${priorHash} then trace end as trace,trace_hash as hash from draugh_boards where board=${key}) t`;
    if (!row) throw new Error("Board deleted");
    if (row.trace === null && prior !== undefined) return prior.steps;
    const steps = parseTraceContent(row.trace ?? "[]").steps;
    cachedTrace = { hash: row.hash, steps };
    return steps;
  };
  return {
    snapshot,
    snapshotMeta,
    getCard,
    getCards,
    commitCard: (input, eventOf) =>
      mutate<CardRecord, BadRequestError | ConflictError>((m) => {
        const { author, idempotencyKey, placement: _placement, request, ...payload } = input;
        return withReplay(m, author, idempotencyKey, ["commit", request ?? payload], (replay) =>
          writeCard(m, input, replay),
        );
      }, eventOf),
    deriveCard: (request, author, build, eventOf) =>
      mutate<CardRecord, BadRequestError | ConflictError | NotFoundError | PayloadTooLargeError>((m) => {
        const { sourceId, idempotencyKey } = request;
        return withReplay(m, author, idempotencyKey, ["kind" in request ? "edit" : "fork", request], async (replay) => {
          const stored = findCard(m.board, sourceId);
          const [source] = stored ? await loadCards(m.tx, key, [stored]) : [];
          if (!source) return new Refusal(new NotFoundError({ message: `card ${sourceId} not found` }));
          const input = build(source);
          if (input instanceof Error) return new Refusal(input);
          return writeCard(m, { ...input, author, idempotencyKey }, replay);
        });
      }, eventOf),
    revertCard: ({ cardId, targetSha, author, idempotencyKey }, eventOf) =>
      mutate<CardRecord | null, BadRequestError | ConflictError>(
        (m) =>
          withReplay(m, author, idempotencyKey, ["revert", cardId, targetSha], async (replay) => {
            const current = findCard(m.board, cardId);
            if (!current) return null;
            const content = await contentAt(m.tx, key, current, targetSha);
            if (content === null) return null;
            return writeCard(
              m,
              {
                ...current,
                content,
                frame: undefined,
                edges: undefined,
                author,
                idempotencyKey,
                message: `revert ${cardId} to ${targetSha}`,
              },
              replay,
            );
          }),
        eventOf,
      ),
    placeCard: (id, patch, author, eventOf) =>
      mutate(async ({ board, seq, tx, commit }) => {
        const current = findCard(board, id);
        if (!current) return null;
        const { edges, ...framePatch } = patch;
        const broken = checkIncoming(board.edges, id, edges);
        if (broken) return broken;
        const lock =
          framePatch.h !== undefined && framePatch.heightMode === undefined ? { heightMode: "fixed" as const } : {};
        const card = { ...current, frame: { ...current.frame, ...framePatch, ...lock }, seq, author };
        await commit(
          { cards: upsert(board, card), edges: replaceIncomingEdges(board.edges, id, edges) },
          `place ${id}`,
          author,
        );
        return (await loadCards(tx, key, [card]))[0] ?? null;
      }, eventOf),
    syncAutoFitHeight: (id, height, eventOf) =>
      mutate(async ({ board, seq, tx, save }) => {
        const current = findCard(board, id);
        if (!current) return null;
        const h = height === undefined ? current.frame.h : clampAutoHeight(current.kind, height);
        const changed = current.frame.heightMode === "auto" && Math.abs(h - current.frame.h) >= AUTOFIT_HYSTERESIS_PX;
        const next = changed ? { ...current, frame: { ...current.frame, h }, seq } : current;
        if (changed) await save({ ...board, seq, cards: upsert(board, next) });
        const [card] = await loadCards(tx, key, [next]);
        return card ? { card, changed } : null;
      }, eventOf),
    deleteCard: (id, author, eventOf) =>
      mutate(async ({ board, seq, commit }) => {
        if (!findCard(board, id)) return { deleted: false, seq: board.seq };
        await commit(
          {
            cards: board.cards.filter((c) => c.id !== id),
            edges: board.edges.filter((e) => e.from !== id && e.to !== id),
          },
          `delete ${id}`,
          author,
        );
        return { deleted: true, seq };
      }, eventOf),
    contentAt: (id, sha) =>
      Effect.flatMap(findCardMeta(id), (card) =>
        card ? query(() => contentAt(sql, key, card, sha)) : Effect.succeed(null),
      ),
    history: (id, limit) =>
      Effect.flatMap(findCardMeta(id), (card) =>
        card
          ? query(
              async () =>
                await sql<CardRevision[]>`
        select sha,rev,'v'||rev as label,version as "baseVersion",author,message,at from draugh_history
        where board=${key} and card=${id} and kind=${card.kind} and author is not null order by ordinal desc limit ${limit}`,
            )
          : Effect.succeed(null),
      ),
    boardHistory: (limit) =>
      query(
        async () =>
          await sql<BoardSnapshotSummary[]>`
        select sha,left(sha,7) as "shortSha",message,author,at,sha=head as "isHead" from draugh_history join draugh_boards using(board)
        where board=${key} and author is not null order by ordinal desc limit ${limit}`,
      ),
    restoreBoard: (target, author, eventOf) =>
      mutate(async (m) => {
        const { tx, board, seq, commit } = m;
        const prior = await revisionAt(tx, key, target);
        if (!prior) return null;
        await loadCards(tx, key, prior.board.cards);
        const sha = await commit(
          {
            ...prior.board,
            cards: await restoredCards(m, prior.board.cards),
            canvasShapes: prior.board.canvasShapes ?? [],
            canvasFrames: prior.board.canvasFrames ?? [],
            agentPrimitives: prior.board.agentPrimitives ?? [],
            markCounter: Math.max(prior.board.markCounter, board.markCounter),
          },
          `restore snapshot ${prior.sha.slice(0, 7)}`,
          author,
        );
        return { sha, seq, restoredFrom: prior.sha };
      }, eventOf),
    readMarks: () =>
      query(async () => {
        const [row] = await sql<
          { marks: string }[]
        >`select (state::json->'marks')::text as marks from draugh_boards where board=${key}`;
        if (!row) throw new Error("Board deleted");
        return decodeMarks(row.marks);
      }),
    getMark: (id) => Effect.map(snapshotMeta(), (state) => state.marks.find((mark) => mark.id === id) ?? null),
    nextMarkId: () =>
      mutate(async ({ board, save }) => {
        const markCounter = board.markCounter + 1;
        await save({ ...board, markCounter });
        return decodeMarkId(`m${markCounter}`);
      }),
    createMark: (mark, eventOf) =>
      mutate(async ({ board, seq, commit }) => {
        const prior = board.marks.find((m) => isRetryOf(mark, m));
        if (prior) return { mark: prior, replayed: true };
        const markCounter = board.markCounter + 1;
        const saved = { ...mark, id: decodeMarkId(`m${markCounter}`), seq };
        await commit({ markCounter, marks: [...board.marks, saved] }, `mark ${saved.id}`, mark.author);
        return { mark: saved, replayed: false };
      }, eventOf),
    saveMark: (mark, eventOf) =>
      mutate(async ({ board, seq, commit }) => {
        const saved = { ...mark, seq };
        await commit(
          { marks: [...board.marks.filter((m) => m.id !== mark.id), saved] },
          `mark ${mark.id}`,
          mark.author,
        );
        return saved;
      }, eventOf),
    updateMark: (id, change, eventOf) =>
      mutate(async ({ board, seq, commit }) => {
        const latest = board.marks.find((m) => m.id === id);
        if (!latest) return null;
        const next = change(latest);
        if (next === latest) return { mark: latest, changed: false };
        const mark = { ...next, seq };
        await commit({ marks: [...board.marks.filter((m) => m.id !== id), mark] }, `mark ${id}`, mark.author);
        return { mark, changed: true };
      }, eventOf),
    submitMarks: (picked, submittedAt, author, request, eventOf) =>
      mutate(async ({ board, seq, commit, tx }) => {
        const ids = request.markIds ? picked : withoutSent(board, picked);
        const token = request.idempotencyKey;
        const fingerprint = createHash("sha256")
          .update(JSON.stringify([request.markIds, request.message]))
          .digest("hex");
        if (token !== undefined) {
          const [prior] = await tx<
            { seq: string; submitted: string; ids: string[]; fingerprint: string }[]
          >`select seq,submitted,ids,fingerprint from draugh_submissions where board=${key} and author=${author} and token=${token}`;
          if (prior) {
            if (prior.fingerprint !== fingerprint)
              return new Refusal(
                new ConflictError({
                  message: "Idempotency-Key reused with a different payload",
                  currentBaseVersion: null,
                }),
              );
            return {
              seq: Number(prior.seq),
              submittedAt: prior.submitted,
              markIds: prior.ids.map((id) => decodeMarkId(id)),
              replayed: true,
            };
          }
        }
        if (!ids.length && !request.message?.trim())
          return { seq: board.seq, submittedAt, markIds: ids, replayed: true };
        if (token !== undefined)
          await tx`insert into draugh_submissions(board,author,token,fingerprint,seq,submitted,ids) values(${key},${author},${token},${fingerprint},${seq},${submittedAt},${tx.array([...ids])}::text[])`;
        const targets = new Set(ids);
        await commit(
          { marks: board.marks.map((m) => (targets.has(m.id) ? { ...m, submittedAt } : m)) },
          `submit review (${ids.length})`,
          author,
        );
        return { seq, submittedAt, markIds: ids, replayed: false };
      }, eventOf),
    setPalette: (palette, author, eventOf) =>
      mutate(async ({ commit, seq }) => {
        await commit({ palette }, `palette ${palette}`, author);
        return seq;
      }, eventOf),
    setEdge: (edge, connect, author, eventOf) =>
      mutate<EdgeUpdate, BadRequestError | NotFoundError>(async ({ commit, seq, board }) => {
        const missing = [edge.from, edge.to].find((id) => !findCard(board, id));
        if (missing) return new Refusal(new NotFoundError({ message: `card ${missing} not found` }));
        const broken = connect && checkTree(board.edges, [edge]);
        if (broken) return broken;
        const edges = toggledEdges(board.edges, edge, connect);
        if (!edges) return { edges: board.edges, seq: board.seq, changed: false };
        await commit({ edges }, `${connect ? "connect" : "disconnect"} ${edge.from} -> ${edge.to}`, author);
        return { edges, seq, changed: true };
      }, eventOf),
    updateCanvas: (change, message, author, eventOf) =>
      mutate(async ({ board, commit, seq }) => {
        const latest = sceneOf(board);
        const edit = await Effect.runPromise(Effect.result(change(latest)));
        if (Result.isFailure(edit)) return new Refusal(edit.failure);
        const { canvasShapes, canvasFrames, agentPrimitives } = { ...latest, ...edit.success };
        await commit({ canvasShapes, canvasFrames, agentPrimitives }, message, author);
        return { ...edit.success, seq };
      }, eventOf),
    setHumanCanvas: (canvasShapes, canvasFrames, author, eventOf) =>
      mutate(async ({ commit, seq }) => {
        await commit({ canvasShapes, canvasFrames }, "canvas", author);
        return seq;
      }, eventOf),
    readTrace: () => query(() => readTraceRow(sql)),
    updateTrace: (update) =>
      query(async () => {
        const result = await sql.begin(async (tx) => {
          const trace = await readTraceRow(tx);
          requireOpen();
          const next = update(trace);
          const json = JSON.stringify(next);
          const hash = createHash("md5").update(json).digest("hex");
          await tx`update draugh_boards set trace=${json},trace_hash=${hash} where board=${key}`;
          return { next, hash };
        });
        cachedTrace = { hash: result.hash, steps: result.next };
        return result.next;
      }),
  };
};

/** Once `closed` aborts, the store refuses writes. */
export const makeBoardStore = (sql: Sql, dir: string, palette: Palette = "night", closed?: AbortSignal) =>
  query(async () => {
    const key = boardKey(dir);
    await initializeBoard(sql, key, dir, palette);
    return openBoard(sql, key, closed);
  });

export const BoardStoreLayer = (sql: Sql, dir: string): Layer.Layer<BoardStore, InternalError> =>
  Layer.effect(BoardStore, makeBoardStore(sql, dir));
