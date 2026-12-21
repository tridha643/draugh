import { createHash, randomBytes } from "node:crypto";
import { Effect, Layer, Result, Schema } from "effect";
import type { Sql } from "postgres";
import type { CardRevision } from "../../domain/api.ts";
import {
  baseVersionOf,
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
import { detachRemovedTargets, edgeTargetId } from "../../domain/mark-targets.ts";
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
  type CanvasEdit,
  type MutationEvent,
  type BoardStoreShape,
  type CommitCardInput,
  type EdgeUpdate,
} from "../../ports/board-store.ts";
import { boardKey } from "./database.ts";
import { initializeBoard } from "./import.ts";
import {
  applyHistoryDelta,
  decodeBoardFile,
  decodeHistoryDelta,
  decodePalette,
  KEYFRAME_INTERVAL,
  loadCard,
  loadCards,
  saveBody,
  saveDelta,
  saveRevision,
  type BoardFile,
  type HistoryDelta,
  type StoredCard,
} from "./records.ts";
import {
  deleteCardRow,
  deleteEdgeRow,
  deleteTouchingEdgeRows,
  detachMarkTargets,
  filterUnsentMarkIds,
  findIdempotencyEntry,
  findMarkRetry,
  readBoardAtomic,
  readCardChecked,
  readCardIdSet,
  readCardRow,
  readCardsByIds,
  readEdgeRows,
  readMarkChecked,
  readMarkRow,
  replaceIncomingEdgeRows,
  saveIdempotencyEntry,
  saveKeyframeFromTables,
  stampSubmittedMarks,
  syncAgentPrimitives,
  syncCanvasFrames,
  syncCanvasShapes,
  upsertCardRow,
  upsertEdgeRow,
  upsertMarkRow,
  writeBoardRecords,
  type RemovedTarget,
} from "./tables.ts";

export const isValidSha = (sha: string) => /^[0-9a-f]{7,40}$/.test(sha);
const decodeMarks = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(MarkRecord)));
const decodeMarkId = Schema.decodeSync(MarkRecord.fields.id);
const query = <A>(fn: () => Promise<A>) =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) => new InternalError({ message: "Board database operation failed", cause }),
  });
const findCard = (state: BoardFile, id: CardId) => state.cards.find((c) => c.id === id);

const replayFromKeyframe = async (sql: Sql, key: string, targetOrdinal: string): Promise<BoardFile> => {
  const [kf] = await sql<
    { ordinal: string; state: string | null }[]
  >`select ordinal,state from draugh_history where board=${key} and is_keyframe and ordinal <= ${targetOrdinal} order by ordinal desc limit 1`;
  if (!kf || kf.state === null) throw new Error("Missing keyframe state");
  let board = decodeBoardFile(kf.state);
  const deltas = await sql<
    { delta: string | null }[]
  >`select delta from draugh_history where board=${key} and ordinal > ${kf.ordinal} and ordinal <= ${targetOrdinal} order by ordinal asc`;
  for (const row of deltas) {
    if (row.delta === null) throw new Error("Missing history delta");
    board = applyHistoryDelta(board, decodeHistoryDelta(row.delta));
  }
  return board;
};

const revisionAt = async (sql: Sql, key: string, sha: string) => {
  if (!isValidSha(sha)) return null;
  const matches = await sql<
    { sha: string; ordinal: string; is_keyframe: boolean; state: string | null }[]
  >`select sha,ordinal,is_keyframe,state from draugh_history where board=${key} and sha like ${sha + "%"} limit 2`;
  const target = matches[0];
  if (!target || matches.length !== 1) return null;
  if (!target.is_keyframe) return { board: await replayFromKeyframe(sql, key, target.ordinal), sha: target.sha };
  if (target.state === null) throw new Error("Missing keyframe state");
  return { board: decodeBoardFile(target.state), sha: target.sha };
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
  readonly idempotencyKey: string;
  readonly fingerprint: string;
}

interface BoardRow {
  readonly head: string | null;
  readonly seq: string;
  readonly palette: string;
  readonly mark_counter: number;
  readonly commits_since_keyframe: number;
  readonly uncommitted_cards: ReadonlyArray<string>;
}

type DeltaChanges = Omit<HistoryDelta, "seq" | "markCounter">;

interface CommitOptions {
  readonly card?: StoredCard;
  readonly markCounter?: number;
  readonly palette?: Palette;
  readonly replay?: Replay;
  readonly skipUncommittedId?: CardId;
}

const sceneOf = (board: BoardFile): Scene => ({
  canvasShapes: [],
  canvasFrames: [],
  agentPrimitives: [],
  ...board,
});

const updateBoardHeader = async (
  tx: Sql,
  key: string,
  header: {
    readonly sha: string;
    readonly seq: number;
    readonly palette: Palette;
    readonly markCounter: number;
    readonly commitsSinceKeyframe: number;
  },
) => {
  await tx`
    update draugh_boards
    set head=${header.sha}, seq=${header.seq}, palette=${header.palette}, mark_counter=${header.markCounter},
        commits_since_keyframe=${header.commitsSinceKeyframe}, uncommitted_cards='{}'
    where board=${key}`;
};

const writeKeyframeCommit = async (
  tx: Sql,
  key: string,
  header: { readonly sha: string; readonly seq: number; readonly palette: Palette; readonly markCounter: number },
  meta: { readonly author: InstanceId; readonly message: string; readonly at: string; readonly card?: StoredCard },
) => {
  await updateBoardHeader(tx, key, { ...header, commitsSinceKeyframe: 0 });
  await saveKeyframeFromTables(tx, key, header.sha, meta.author, meta.message, meta.at, meta.card);
};

const writeDeltaCommit = async (
  tx: Sql,
  key: string,
  row: BoardRow,
  changes: DeltaChanges,
  header: { readonly sha: string; readonly seq: number; readonly palette: Palette; readonly markCounter: number },
  meta: {
    readonly author: InstanceId;
    readonly message: string;
    readonly at: string;
    readonly card?: StoredCard;
    readonly skipUncommittedId?: CardId;
  },
) => {
  const pendingIds = row.uncommitted_cards.filter((id) => id !== meta.skipUncommittedId);
  const folded = await readCardsByIds(tx, key, pendingIds);
  const upsertCards = [...folded, ...(changes.upsertCards ?? [])];
  const delta: HistoryDelta = {
    ...changes,
    seq: header.seq,
    markCounter: header.markCounter,
    ...(upsertCards.length === 0 ? {} : { upsertCards }),
  };
  await saveDelta(tx, key, delta, header.sha, meta.author, meta.message, meta.at, meta.card);
  await updateBoardHeader(tx, key, { ...header, commitsSinceKeyframe: row.commits_since_keyframe + 1 });
};

const buildCommitMeta = (author: InstanceId, message: string, opts: CommitOptions) => ({
  author,
  message,
  at: new Date().toISOString(),
  ...(opts.card === undefined ? {} : { card: opts.card }),
  ...(opts.skipUncommittedId === undefined ? {} : { skipUncommittedId: opts.skipUncommittedId }),
});

const persistReplay = async (tx: Sql, key: string, author: InstanceId, sha: string, opts: CommitOptions) => {
  if (!opts.replay || !opts.card) return;
  await saveIdempotencyEntry(tx, key, author, opts.replay.idempotencyKey, {
    fingerprint: opts.replay.fingerprint,
    sha,
    card: opts.card,
  });
};

const transaction = (tx: Sql, key: string, row: BoardRow) => {
  const currentSeq = Number(row.seq);
  const seq = currentSeq + 1;
  const palette = decodePalette(row.palette);
  const markCounter = row.mark_counter;
  const uncommittedCards = row.uncommitted_cards;

  const commit = async (changes: DeltaChanges, message: string, author: InstanceId, opts: CommitOptions = {}) => {
    const header = {
      sha: randomBytes(20).toString("hex"),
      seq,
      palette: opts.palette ?? palette,
      markCounter: opts.markCounter ?? markCounter,
    };
    const meta = buildCommitMeta(author, message, opts);
    const writeKeyframe = row.head === null || row.commits_since_keyframe + 1 >= KEYFRAME_INTERVAL;
    if (writeKeyframe) await writeKeyframeCommit(tx, key, header, meta);
    else await writeDeltaCommit(tx, key, row, changes, header, meta);
    await persistReplay(tx, key, author, header.sha, opts);
    return header.sha;
  };

  return { tx, key, currentSeq, seq, palette, markCounter, uncommittedCards, commit };
};
type Mutation = ReturnType<typeof transaction>;

const revisionFrame = async (m: Mutation, input: CommitCardInput, current?: StoredCard) => {
  const known = input.frame ?? current?.frame;
  if (known !== undefined) return known;
  if (input.placement === undefined) return resolveFrame(input.kind, input.content, undefined);
  const loaded = await readBoardAtomic(m.tx, m.key);
  if (!loaded) throw new Error("Board deleted");
  return input.placement(sceneOf(loaded.board));
};

const createRevision = async (m: Mutation, input: CommitCardInput, current?: StoredCard): Promise<StoredCard> => {
  const { id, kind, content, author } = input;
  const kits = resolveCardKits(kind, input.kits, current?.kits);
  const meta = resolveCardMeta(kind, input.meta, current?.meta);
  return {
    id,
    kind,
    title: resolveCardTitle(id, input.title, current?.title),
    seq: m.seq,
    author,
    baseVersion: baseVersionOf(content),
    rev: (current?.rev ?? 0) + 1,
    updatedAt: new Date().toISOString(),
    frame: await revisionFrame(m, input, current),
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
const restoredCards = async (tx: Sql, key: string, board: BoardFile, seq: number, cards: ReadonlyArray<StoredCard>) => {
  const rows = await tx<{ card: string; rev: number }[]>`
    select card,max(rev) rev from draugh_history where board=${key} and card is not null group by card`;
  const newest = new Map(rows.map((row) => [row.card, row.rev]));
  return cards.map((card) => {
    const current = findCard(board, card.id);
    if (current?.seq === card.seq) return card;
    return { ...card, seq, rev: Math.max(card.rev, current?.rev ?? 0, newest.get(card.id) ?? 0) + 1 };
  });
};

const applyIncomingEdges = async (
  m: Mutation,
  id: CardId,
  edges: ReadonlyArray<Edge> | undefined,
): Promise<
  | Refusal<BadRequestError>
  | { readonly delta: Pick<DeltaChanges, "replaceIncoming" | "patchMarks">; readonly apply: () => Promise<void> }
> => {
  if (edges === undefined) return { delta: {}, apply: async () => {} };
  const existing = await readEdgeRows(m.tx, m.key);
  const broken = checkIncoming(
    existing.map((r) => r.edge),
    id,
    edges,
  );
  if (broken) return broken;
  let patchMarks: ReadonlyArray<MarkRecord> = [];
  return {
    get delta() {
      return {
        replaceIncoming: { id, edges },
        ...(patchMarks.length === 0 ? {} : { patchMarks }),
      };
    },
    apply: async () => {
      const removed = await replaceIncomingEdgeRows(m.tx, m.key, id, existing, edges);
      patchMarks = await detachMarkTargets(m.tx, m.key, m.seq, removed);
    },
  };
};

const writeCard = async (m: Mutation, input: CommitCardInput, replay: Replay) => {
  const { key, tx } = m;
  const current = (await readCardRow(tx, key, input.id)) ?? undefined;
  const currentBaseVersion = current?.baseVersion ?? null;
  if (currentBaseVersion !== input.baseVersion) {
    return new Refusal(
      new ConflictError({
        message: input.baseVersion === null ? "card already exists" : "stale baseVersion",
        currentBaseVersion,
      }),
    );
  }
  const edgePlan = await applyIncomingEdges(m, input.id, input.edges);
  if (refused(edgePlan)) return edgePlan;
  const card = await createRevision(m, input, current);
  await saveBody(tx, key, card.baseVersion, input.content);
  await upsertCardRow(tx, key, card);
  await edgePlan.apply();
  await m.commit(
    { upsertCards: [card], ...edgePlan.delta },
    input.message.replace(/\s+/g, " ").trim() || "update",
    input.author,
    { replay, card, skipUncommittedId: card.id },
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
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const prior = await findIdempotencyEntry(m.tx, m.key, author, idempotencyKey);
  if (!prior) return fresh({ idempotencyKey, fingerprint });
  if (prior.fingerprint !== fingerprint) {
    const current = await readCardRow(m.tx, m.key, prior.card.id);
    return new Refusal(
      new ConflictError({
        message: "Idempotency-Key reused with a different payload",
        currentBaseVersion: current?.baseVersion ?? null,
      }),
    );
  }
  const [card] = await loadCards(m.tx, m.key, [prior.card]);
  if (!card) throw new Error("Missing replay card");
  return card;
};

const refused = <A, E>(value: A | Refusal<E>): value is Refusal<E> => value instanceof Refusal;

const syncPart = async <T, D>(
  items: T | undefined,
  kind: RemovedTarget["kind"],
  sync: (value: T) => Promise<{ readonly delta: D | undefined; readonly removed: ReadonlyArray<string> }>,
): Promise<{ readonly delta: D | undefined; readonly targets: ReadonlyArray<RemovedTarget> }> => {
  if (items === undefined) return { delta: undefined, targets: [] };
  const res = await sync(items);
  return { delta: res.delta, targets: res.removed.map((id) => ({ kind, id })) };
};

const syncCanvasChanges = async (tx: Sql, key: string, seq: number, edit: CanvasEdit): Promise<DeltaChanges> => {
  const shapes = await syncPart(edit.canvasShapes, "shape", (v) => syncCanvasShapes(tx, key, v));
  const frames = await syncPart(edit.canvasFrames, "frame", (v) => syncCanvasFrames(tx, key, v));
  const primitives = await syncPart(edit.agentPrimitives, "primitive", (v) => syncAgentPrimitives(tx, key, v));
  const freed = await detachMarkTargets(tx, key, seq, [...shapes.targets, ...frames.targets, ...primitives.targets]);
  return {
    ...(shapes.delta === undefined ? {} : { canvasShapes: shapes.delta }),
    ...(frames.delta === undefined ? {} : { canvasFrames: frames.delta }),
    ...(primitives.delta === undefined ? {} : { agentPrimitives: primitives.delta }),
    ...(freed.length === 0 ? {} : { patchMarks: freed }),
  };
};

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
    while (current.length) {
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
    const loaded = await readBoardAtomic(sql, key, prior?.meta).catch((cause: unknown) => {
      cached = undefined;
      throw cause;
    });
    if (!loaded) {
      if (prior) return prior;
      throw new Error("Board deleted");
    }
    const { head, board: state } = loaded;
    const entry: SnapshotEntry = {
      meta: toBoardSummary(head, state),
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
        const [row] = await tx<BoardRow[]>`
          select head,seq,palette,mark_counter,commits_since_keyframe,uncommitted_cards
          from draugh_boards where board=${key} for update`;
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
          const stored = await readCardRow(m.tx, key, sourceId);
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
            const current = await readCardRow(m.tx, key, cardId);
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
      mutate(async (m) => {
        const current = await readCardRow(m.tx, key, id);
        if (!current) return null;
        const { edges, ...framePatch } = patch;
        const edgePlan = await applyIncomingEdges(m, id, edges);
        if (refused(edgePlan)) return edgePlan;
        const lock =
          framePatch.h !== undefined && framePatch.heightMode === undefined ? { heightMode: "fixed" as const } : {};
        const card = { ...current, frame: { ...current.frame, ...framePatch, ...lock }, seq: m.seq, author };
        await upsertCardRow(m.tx, key, card);
        await edgePlan.apply();
        await m.commit({ upsertCards: [card], ...edgePlan.delta }, `place ${id}`, author, { skipUncommittedId: id });
        return (await loadCards(m.tx, key, [card]))[0] ?? null;
      }, eventOf),
    syncAutoFitHeight: (id, height, eventOf) =>
      mutate(async ({ seq, tx, uncommittedCards }) => {
        const current = await readCardRow(tx, key, id);
        if (!current) return null;
        const h = height === undefined ? current.frame.h : clampAutoHeight(current.kind, height);
        const changed = current.frame.heightMode === "auto" && Math.abs(h - current.frame.h) >= AUTOFIT_HYSTERESIS_PX;
        const next = changed ? { ...current, frame: { ...current.frame, h }, seq } : current;
        if (changed) {
          await upsertCardRow(tx, key, next);
          const pending = [...uncommittedCards.filter((cardId) => cardId !== id), id];
          await tx`update draugh_boards set seq=${seq}, uncommitted_cards=${tx.array(pending)}::text[] where board=${key}`;
        }
        const [card] = await loadCards(tx, key, [next]);
        return card ? { card, changed } : null;
      }, eventOf),
    deleteCard: (id, author, eventOf) =>
      mutate(async ({ currentSeq, seq, tx, commit }) => {
        const current = await readCardRow(tx, key, id);
        if (!current) return { deleted: false, seq: currentSeq };
        await deleteCardRow(tx, key, id);
        const edgeTargets = await deleteTouchingEdgeRows(tx, key, id);
        const freed = await detachMarkTargets(tx, key, seq, [{ kind: "card", id }, ...edgeTargets]);
        await commit(
          { deleteCardIds: [id], ...(freed.length === 0 ? {} : { patchMarks: freed }) },
          `delete ${id}`,
          author,
          { skipUncommittedId: id },
        );
        return { deleted: true, seq };
      }, eventOf),
    contentAt: (id, sha) =>
      query(async () => {
        const card = await readCardChecked(sql, key, id);
        return card ? contentAt(sql, key, card, sha) : null;
      }),
    history: (id, limit) =>
      query(async () => {
        const card = await readCardChecked(sql, key, id);
        if (!card) return null;
        return await sql<CardRevision[]>`
          select sha,rev,'v'||rev as label,version as "baseVersion",author,message,at from draugh_history
          where board=${key} and card=${id} and kind=${card.kind} and author is not null order by ordinal desc limit ${limit}`;
      }),
    boardHistory: (limit) =>
      query(
        async () =>
          await sql<BoardSnapshotSummary[]>`
        select sha,left(sha,7) as "shortSha",message,author,at,sha=head as "isHead" from draugh_history join draugh_boards using(board)
        where board=${key} and author is not null order by ordinal desc limit ${limit}`,
      ),
    restoreBoard: (target, author, eventOf) =>
      mutate(async ({ tx, seq, markCounter }) => {
        const prior = await revisionAt(tx, key, target);
        if (!prior) return null;
        await loadCards(tx, key, prior.board.cards);
        const current = await readBoardAtomic(tx, key);
        if (!current) throw new Error("Board deleted");
        const nextCards = await restoredCards(tx, key, current.board, seq, prior.board.cards);
        const next = detach(current.board, {
          ...prior.board,
          seq,
          cards: nextCards,
          canvasShapes: prior.board.canvasShapes ?? [],
          canvasFrames: prior.board.canvasFrames ?? [],
          agentPrimitives: prior.board.agentPrimitives ?? [],
          markCounter: Math.max(prior.board.markCounter, markCounter),
        });
        const sha = randomBytes(20).toString("hex");
        await writeBoardRecords(tx, key, next);
        await saveRevision(
          tx,
          key,
          next,
          sha,
          author,
          `restore snapshot ${prior.sha.slice(0, 7)}`,
          new Date().toISOString(),
        );
        await tx`
          update draugh_boards
          set head=${sha}, seq=${seq}, palette=${next.palette}, mark_counter=${next.markCounter},
              commits_since_keyframe=0, uncommitted_cards='{}'
          where board=${key}`;
        return { sha, seq, restoredFrom: prior.sha };
      }, eventOf),
    readMarks: () =>
      query(async () => {
        const [row] = await sql<{ marks: string }[]>`
          select '[' || coalesce((select string_agg(data, ',' order by ord) from draugh_marks where board=b.board), '') || ']' as marks
          from draugh_boards b where board=${key}`;
        if (!row) throw new Error("Board deleted");
        return decodeMarks(row.marks);
      }),
    getMark: (id) => query(() => readMarkChecked(sql, key, id)),
    nextMarkId: () =>
      mutate(async ({ markCounter, tx }) => {
        const next = markCounter + 1;
        await tx`update draugh_boards set mark_counter=${next} where board=${key}`;
        return decodeMarkId(`m${next}`);
      }),
    createMark: (mark, eventOf) =>
      mutate(async ({ markCounter, seq, tx, commit }) => {
        const prior = await findMarkRetry(tx, key, mark.author, mark.idempotencyKey);
        if (prior) return { mark: prior, replayed: true };
        const nextCounter = markCounter + 1;
        const saved = { ...mark, id: decodeMarkId(`m${nextCounter}`), seq };
        await upsertMarkRow(tx, key, saved);
        await commit({ upsertMarks: [saved] }, `mark ${saved.id}`, mark.author, { markCounter: nextCounter });
        return { mark: saved, replayed: false };
      }, eventOf),
    saveMark: (mark, eventOf) =>
      mutate(async ({ seq, tx, commit }) => {
        const saved = { ...mark, seq };
        await upsertMarkRow(tx, key, saved);
        await commit({ upsertMarks: [saved] }, `mark ${mark.id}`, mark.author);
        return saved;
      }, eventOf),
    updateMark: (id, change, eventOf) =>
      mutate(async ({ seq, tx, commit }) => {
        const latest = await readMarkRow(tx, key, id);
        if (!latest) return null;
        const next = change(latest);
        if (next === latest) return { mark: latest, changed: false };
        const mark = { ...next, seq };
        await upsertMarkRow(tx, key, mark);
        await commit({ upsertMarks: [mark] }, `mark ${id}`, mark.author);
        return { mark, changed: true };
      }, eventOf),
    submitMarks: (picked, submittedAt, author, request, eventOf) =>
      mutate(async ({ currentSeq, seq, commit, tx }) => {
        const ids = request.markIds ? picked : await filterUnsentMarkIds(tx, key, picked);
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
          return { seq: currentSeq, submittedAt, markIds: ids, replayed: true };
        if (token !== undefined)
          await tx`insert into draugh_submissions(board,author,token,fingerprint,seq,submitted,ids) values(${key},${author},${token},${fingerprint},${seq},${submittedAt},${tx.array([...ids])}::text[])`;
        await stampSubmittedMarks(tx, key, ids, submittedAt);
        await commit({ submitMarks: { ids, submittedAt } }, `submit review (${ids.length})`, author);
        return { seq, submittedAt, markIds: ids, replayed: false };
      }, eventOf),
    setPalette: (palette, author, eventOf) =>
      mutate(async ({ commit, seq }) => {
        await commit({ palette }, `palette ${palette}`, author, { palette });
        return seq;
      }, eventOf),
    setEdge: (edge, connect, author, eventOf) =>
      mutate<EdgeUpdate, BadRequestError | NotFoundError>(async ({ commit, currentSeq, seq, tx }) => {
        const present = await readCardIdSet(tx, key, [edge.from, edge.to]);
        const missing = [edge.from, edge.to].find((id) => !present.has(id));
        if (missing) return new Refusal(new NotFoundError({ message: `card ${missing} not found` }));
        const existingRows = await readEdgeRows(tx, key);
        const existing = existingRows.map((r) => r.edge);
        const broken = connect && checkTree(existing, [edge]);
        if (broken) return broken;
        const edges = toggledEdges(existing, edge, connect);
        if (!edges) return { edges: existing, seq: currentSeq, changed: false };
        if (connect) {
          const saved = edges.find((e) => e.from === edge.from && e.to === edge.to);
          if (!saved) throw new Error("Missing toggled edge");
          await upsertEdgeRow(tx, key, saved, existingRows);
          await commit({ upsertEdge: saved }, `connect ${edge.from} -> ${edge.to}`, author);
        } else {
          await deleteEdgeRow(tx, key, edge.from, edge.to);
          const freed = await detachMarkTargets(tx, key, seq, [{ kind: "edge", id: edgeTargetId(edge) }]);
          await commit(
            { removeEdge: { from: edge.from, to: edge.to }, ...(freed.length === 0 ? {} : { patchMarks: freed }) },
            `disconnect ${edge.from} -> ${edge.to}`,
            author,
          );
        }
        return { edges, seq, changed: true };
      }, eventOf),
    updateCanvas: (change, message, author, eventOf) =>
      mutate(async ({ tx, commit, seq }) => {
        const loaded = await readBoardAtomic(tx, key);
        if (!loaded) throw new Error("Board deleted");
        const latest = sceneOf(loaded.board);
        const edit = await Effect.runPromise(Effect.result(change(latest)));
        if (Result.isFailure(edit)) return new Refusal(edit.failure);
        const delta = await syncCanvasChanges(tx, key, seq, edit.success);
        await commit(delta, message, author);
        return { ...edit.success, seq };
      }, eventOf),
    setHumanCanvas: (canvasShapes, canvasFrames, author, eventOf) =>
      mutate(async ({ tx, commit, seq }) => {
        const delta = await syncCanvasChanges(tx, key, seq, { canvasShapes, canvasFrames });
        await commit(delta, "canvas", author);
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
