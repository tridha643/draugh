import { createHash } from "node:crypto";
import { Effect, Layer, Result, Schema } from "effect";
import type { Sql } from "postgres";
import type { CardRevision } from "../../domain/api.ts";
import {
  MarkRecord,
  type BaseVersion,
  type BoardState,
  type BoardSummary,
  type CardId,
  type CardRecord,
  type Palette,
} from "../../domain/board.ts";
import { parseTraceContent, type TraceStep } from "../../domain/trace.ts";
import type { BoardSnapshotSummary } from "../../domain/views.ts";
import { ConflictError, type InternalError } from "../../ports/errors.ts";
import { BoardStore, type BoardStoreShape } from "../../ports/board-store.ts";
import { cardWrites } from "./cards.ts";
import { syncCanvasChanges } from "./canvas.ts";
import { boardKey, runDatabaseCall } from "./database.ts";
import { contentAt, makeMutate, restoreBoard, Refusal } from "./history.ts";
import { initializeBoard } from "./import.ts";
import { loadCard, loadCards, type BoardFile, type StoredCard } from "./records.ts";
import {
  filterUnsentMarkIds,
  findMarkRetry,
  readBoardAtomic,
  readScene,
  readCardChecked,
  readMarkChecked,
  readMarkRow,
  stampSubmittedMarks,
  upsertMarkRow,
} from "./tables.ts";

const decodeMarks = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(MarkRecord)));
const decodeMarkId = Schema.decodeSync(MarkRecord.fields.id);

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

  const snapshotMeta = () => runDatabaseCall(async () => (await readEntry()).meta);
  const snapshot = () => runDatabaseCall(async () => hydrateAll(await readEntry()));
  const getCard = (id: CardId) =>
    runDatabaseCall(async () => {
      const entry = await readEntry();
      const card = entry.meta.cards.find((c) => c.id === id);
      return card === undefined ? null : hydrateCard(entry, card);
    });
  const getCards = (ids: ReadonlyArray<CardId>) =>
    runDatabaseCall(async () => {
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
  const mutate = makeMutate(sql, key, requireOpen);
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
    ...cardWrites(mutate),
    contentAt: (id, sha) =>
      runDatabaseCall(async () => {
        const card = await readCardChecked(sql, key, id);
        return card ? contentAt(sql, key, card, sha) : null;
      }),
    history: (id, limit) =>
      runDatabaseCall(async () => {
        const card = await readCardChecked(sql, key, id);
        if (!card) return null;
        return await sql<CardRevision[]>`
          select sha,rev,'v'||rev as label,version as "baseVersion",author,message,at from draugh_history
          where board=${key} and card=${id} and kind=${card.kind} and author is not null order by ordinal desc limit ${limit}`;
      }),
    boardHistory: (limit) =>
      runDatabaseCall(
        async () =>
          await sql<BoardSnapshotSummary[]>`
        select sha,left(sha,7) as "shortSha",message,author,at,sha=head as "isHead" from draugh_history join draugh_boards using(board)
        where board=${key} and author is not null order by ordinal desc limit ${limit}`,
      ),
    restoreBoard: (target, author, eventOf) => mutate((m) => restoreBoard(m, target, author), eventOf),
    readMarks: () =>
      runDatabaseCall(async () => {
        const [row] = await sql<{ marks: string }[]>`
          select '[' || coalesce((select string_agg(data, ',' order by ord) from draugh_marks where board=b.board), '') || ']' as marks
          from draugh_boards b where board=${key}`;
        if (!row) throw new Error("Board deleted");
        return decodeMarks(row.marks);
      }),
    getMark: (id) => runDatabaseCall(() => readMarkChecked(sql, key, id)),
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
        await commit({ palette }, `palette ${palette}`, author);
        return seq;
      }, eventOf),
    updateCanvas: (change, message, author, eventOf) =>
      mutate(async ({ tx, commit, seq }) => {
        const latest = await readScene(tx, key);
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
    readTrace: () => runDatabaseCall(() => readTraceRow(sql)),
    updateTrace: (update) =>
      runDatabaseCall(async () => {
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
  runDatabaseCall(async () => {
    const key = boardKey(dir);
    await initializeBoard(sql, key, dir, palette);
    return openBoard(sql, key, closed);
  });

export const BoardStoreLayer = (sql: Sql, dir: string): Layer.Layer<BoardStore, InternalError> =>
  Layer.effect(BoardStore, makeBoardStore(sql, dir));
