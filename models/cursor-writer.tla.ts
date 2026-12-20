/**
 * Models `createAtomicWriter` in `src/adapters/events/bus.ts`: callers queue snapshots without waiting, at most one write
 * runs, and one more waits behind it. Starting a flush takes the newest snapshot without yielding, and the write itself is an await, so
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

export const save = () => {
  if (version >= LAST_VERSION) return;
  version += 1;
  latest = version;
  flushQueued = true;
};

export const startFlush = () => {
  if (!flushQueued || writing !== null) return;
  flushQueued = false;
  writing = latest;
  latest = null;
};

export const finishFlush = () => {
  if (writing === null) return;
  onDisk = writing;
  writing = null;
};

/** @always */
export const diskNeverGoesBack = (before: { onDisk: number }) => onDisk >= before.onDisk;

export const nothingIsLeftBehind = () => flushQueued || writing !== null || onDisk === version;
