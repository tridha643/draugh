/**
 * Models `createAtomicWriter` in `src/adapters/events/bus.ts`: callers queue snapshots, at most one write runs, and one
 * more waits behind it. Starting a flush takes the newest snapshot without yielding, and the write itself is an await, so
 * a flush is two steps.
 *
 * Left out: failed writes and a second process.
 */
const LAST_VERSION = 4;

let version = 0;
let latest: number | null = null;
let writing: number | null = null;
let flushQueued = false;
let onDisk = 0;
/** Newest version whose caller has been told the save finished. */
let acknowledged = 0;
/** Newest version waiting on the queued flush and on the running one. */
let waitingOnQueued = 0;
let waitingOnRunning = 0;

export const save = () => {
  if (version >= LAST_VERSION) return;
  version += 1;
  latest = version;
  flushQueued = true;
  waitingOnQueued = version;
};

export const startFlush = () => {
  if (!flushQueued || writing !== null) return;
  flushQueued = false;
  writing = latest;
  latest = null;
  waitingOnRunning = waitingOnQueued;
};

export const finishFlush = () => {
  if (writing === null) return;
  onDisk = writing;
  writing = null;
  acknowledged = waitingOnRunning;
};

export const acknowledgedSavesAreOnDisk = () => onDisk >= acknowledged;

/** @always */
export const diskNeverGoesBack = (before: { onDisk: number }) => onDisk >= before.onDisk;

export const nothingIsLeftBehind = () => flushQueued || writing !== null || onDisk === version;
