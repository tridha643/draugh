/**
 * Models batched snapshot reads and the snapshot cache in `src/adapters/kyber/store.ts`. At most one Postgres read
 * runs at a time (`querying` -> `loaded`); any number of callers arriving after a read started queue in a single
 * follow-up wave whose `SELECT` starts only after the active read settles, so every caller sees every write
 * committed before it arrived (including cross-process writes). Another process may also delete the board and
 * recreate it under the same id, which restarts seq.
 *
 * `version` stands for the board's contents and only grows. `activeMin` and `waitingMin` track the highest board
 * version already committed when any caller in the active or queued wave arrived (0 when that wave is empty), which
 * summarizes an arbitrary number of concurrent callers without symmetry blowup. Each commit gets a new head, while
 * fitting a card's height only raises seq.
 *
 * Left out: card bodies, which are immutable by hash and lazily hydrated on the current snapshot entry, and the mark
 * counter, which is not in a snapshot.
 */
type ReadPhase = "idle" | "querying" | "loaded";

interface Board {
  seq: number;
  head: number;
  version: number;
}

let board: Board = { seq: 1, head: 1, version: 1 };
let cached: Board | null = null;
let readPhase: ReadPhase = "idle";
let loaded: Board | null = null;
let activeMin = 0;
let waitingMin = 0;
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

export const startRead = () => {
  if (readPhase === "idle") {
    readPhase = "querying";
    activeMin = board.version;
    return;
  }
  waitingMin = board.version;
};

export const selectRow = () => {
  if (readPhase !== "querying") return;
  loaded = cached !== null && cached.seq === board.seq && cached.head === board.head ? { ...cached } : { ...board };
  readPhase = "loaded";
};

const advanceWave = () => {
  if (waitingMin > 0) {
    activeMin = waitingMin;
    waitingMin = 0;
    readPhase = "querying";
    loaded = null;
    return;
  }
  activeMin = 0;
  readPhase = "idle";
  loaded = null;
};

export const finishRead = () => {
  if (readPhase !== "loaded" || loaded === null) return;
  if (loaded.version < activeMin) isStale = true;
  cached = { ...loaded };
  advanceWave();
};

export const failRead = (deleted: boolean) => {
  if (readPhase === "idle") return;
  if (deleted) cached = null;
  advanceWave();
};

export const snapshotsShowEveryEarlierWrite = () => !isStale;

export const waitersAlwaysHaveRunningRead = () => readPhase !== "idle" || waitingMin === 0;
