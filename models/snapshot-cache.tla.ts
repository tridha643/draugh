// why: `activeMin` and `waitingMin` hold the highest version committed before any caller in that wave arrived, which stands for any number of callers. Not checked: card bodies and the mark counter.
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
