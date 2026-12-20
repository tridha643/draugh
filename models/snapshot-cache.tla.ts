/**
 * Models the snapshot cache in `src/adapters/kyber/store.ts`. A snapshot remembers the cached board, asks Postgres for
 * the row unless its seq and head match, then loads card bodies and replaces the cache later, so it is two steps. Two
 * snapshots can overlap. Another process may delete the board and make it again under the same id, which restarts seq.
 *
 * `version` stands for the board's contents and only grows. Each commit gets a new head, but fitting a card's height
 * only raises seq.
 *
 * Left out: card bodies, which are stored by hash and never change, and the mark counter, which is not in a snapshot.
 */
type Slot = 1 | 2;
interface Board {
  seq: number;
  head: number;
  version: number;
}

let board: Board = { seq: 1, head: 1, version: 1 };
let cached: Board | null = null;
let loading: { 1: Board | null; 2: Board | null } = { 1: null, 2: null };
let recreated = false;
let isStale = false;

export const write = () => {
  if (board.version >= 4) return;
  board = { seq: board.seq + 1, head: board.version + 1, version: board.version + 1 };
};

export const fitHeight = () => {
  if (board.version >= 4) return;
  board = { ...board, seq: board.seq + 1, version: board.version + 1 };
};

export const recreateBoard = () => {
  if (recreated) return;
  recreated = true;
  board = { seq: 0, head: 0, version: board.version + 1 };
};

export const startSnapshot = (slot: Slot) => {
  if (loading[slot] !== null) return;
  if (cached !== null && cached.seq === board.seq && cached.head === board.head) {
    if (cached.version !== board.version) isStale = true;
    return;
  }
  loading = { ...loading, [slot]: board };
};

export const finishSnapshot = (slot: Slot) => {
  if (loading[slot] === null) return;
  cached = loading[slot];
  loading = { ...loading, [slot]: null };
};

export const snapshotsShowEveryEarlierWrite = () => !isStale;
