import type { Sql } from "postgres";
import type { BaseVersion, CardId } from "../../domain/board-ids.ts";
import type { BoardState, BoardSummary, CardRecord } from "../../domain/board.ts";
import { runDatabaseCall } from "./database.ts";
import { loadCard, loadCards, type BoardFile, type StoredCard } from "./records.ts";
import { readBoardAtomic } from "./tables.ts";

interface Waiter<A> {
  readonly resolve: (value: A) => void;
  readonly reject: (error: unknown) => void;
}

// why: a read in flight may miss a caller's commit, so later callers share the next read instead.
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

export const makeSnapshotReader = (sql: Sql, key: string) => {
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
