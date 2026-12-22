/** The ⌘Z / ⌘⇧Z undo stack: plain (`History`) and with remote updates reconciled on activation (`VersionedHistory`). */
import { mapPreservingIdentity } from "./mapPreservingIdentity";

export const HISTORY_LIMIT = 200;

export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

export interface VersionedSnapshot<T> {
  readonly value: T;
  readonly version: number;
}

export interface VersionedHistory<T, R> {
  readonly past: readonly VersionedSnapshot<T>[];
  readonly present: T;
  readonly future: readonly VersionedSnapshot<T>[];
  readonly version: number;
  readonly remote: R;
}

export type ReconcileSnapshot<T, R> = (snapshot: T, snapshotVersion: number, reference: T, remote: R) => T;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

export function commitHistory<T>(history: History<T>, next: T, limit = HISTORY_LIMIT): History<T> {
  if (next === history.present) return history;
  return { past: [...history.past, history.present].slice(-limit), present: next, future: [] };
}

export function undoHistory<T>(history: History<T>): History<T> {
  const previous = history.past[history.past.length - 1];
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoHistory<T>(history: History<T>): History<T> {
  const [next, ...remainingFuture] = history.future;
  if (next === undefined) return history;
  return {
    past: [...history.past, history.present],
    present: next,
    future: remainingFuture,
  };
}

/** Apply a remote (non-undoable) change to every snapshot so undo never reverts someone else's edit. */
export function rebaseHistory<T>(history: History<T>, transform: (snapshot: T) => T): History<T> {
  const present = transform(history.present);
  const past = mapPreservingIdentity(history.past, transform);
  const future = mapPreservingIdentity(history.future, transform);
  if (present === history.present && past === history.past && future === history.future) {
    return history;
  }
  return { past, present, future };
}

export function canUndo(history: { readonly past: readonly unknown[] }): boolean {
  return history.past.length > 0;
}

export function canRedo(history: { readonly future: readonly unknown[] }): boolean {
  return history.future.length > 0;
}

export function createVersionedHistory<T, R>(present: T, emptyRemote: R): VersionedHistory<T, R> {
  return { past: [], present, future: [], version: 0, remote: emptyRemote };
}

export function commitVersioned<T, R>(
  history: VersionedHistory<T, R>,
  next: T,
  limit = HISTORY_LIMIT,
): VersionedHistory<T, R> {
  if (next === history.present) return history;
  return {
    past: [...history.past, { value: history.present, version: history.version }].slice(-limit),
    present: next,
    future: [],
    version: history.version,
    remote: history.remote,
  };
}

/**
 * Update `present` in place (no undo step) and optionally advance the pure-data remote rebase state
 * without touching dormant `past` or `future` snapshots.
 */
export function replacePresent<T, R>(
  history: VersionedHistory<T, R>,
  next: T,
  nextRemote: R = history.remote,
  bumpVersion = false,
): VersionedHistory<T, R> {
  const version = bumpVersion ? history.version + 1 : history.version;
  if (next === history.present && nextRemote === history.remote && version === history.version) {
    return history;
  }
  return {
    past: history.past,
    present: next,
    future: history.future,
    version,
    remote: nextRemote,
  };
}

/** A stored snapshot's value, reconciled with the remote updates that landed since it was stored. */
function reconciledValue<T, R>(
  entry: VersionedSnapshot<T>,
  history: VersionedHistory<T, R>,
  reference: T,
  reconcile: ReconcileSnapshot<T, R>,
): T {
  return entry.version === history.version ? entry.value : reconcile(entry.value, entry.version, reference, history.remote);
}

/** Undo or redo one step, reconciling only the newly active snapshot when remote updates landed since it was stored. */
export function stepVersioned<T, R>(
  history: VersionedHistory<T, R>,
  dir: "undo" | "redo",
  reconcile: ReconcileSnapshot<T, R>,
): VersionedHistory<T, R> {
  const { past, future, present, version, remote } = history;
  const entry = dir === "undo" ? past[past.length - 1] : future[0];
  if (entry === undefined) return history;
  const left = { value: present, version };
  return {
    past: dir === "undo" ? past.slice(0, -1) : [...past, left],
    present: reconciledValue(entry, history, present, reconcile),
    future: dir === "undo" ? [left, ...future] : future.slice(1),
    version,
    remote,
  };
}

/** Apply a layout-independent transform across all snapshots while keeping each snapshot's remote version intact. */
export function mapVersioned<T, R>(
  history: VersionedHistory<T, R>,
  transform: (snapshot: T) => T,
): VersionedHistory<T, R> {
  const present = transform(history.present);
  const mapEntry = (entry: VersionedSnapshot<T>): VersionedSnapshot<T> => {
    const value = transform(entry.value);
    return value === entry.value ? entry : { value, version: entry.version };
  };
  const past = mapPreservingIdentity(history.past, mapEntry);
  const future = mapPreservingIdentity(history.future, mapEntry);
  if (present === history.present && past === history.past && future === history.future) {
    return history;
  }
  return { past, present, future, version: history.version, remote: history.remote };
}

/** Reconciles and transforms the undo or redo side, walking outward from `present`; the same array when nothing changed. */
function rebaseDormant<T, R>(
  side: "past" | "future",
  history: VersionedHistory<T, R>,
  transform: (snapshot: T) => T,
  reconcile: ReconcileSnapshot<T, R>,
): readonly VersionedSnapshot<T>[] {
  const { version } = history;
  const entries = history[side];
  const rebased = [...entries];
  let changed = false;
  let reference = history.present;
  for (let step = 0; step < entries.length; step++) {
    const i = side === "past" ? entries.length - 1 - step : step;
    const entry = entries[i]!;
    reference = reconciledValue(entry, history, reference, reconcile);
    const value = transform(reference);
    if (value === entry.value && entry.version === version) continue;
    changed = true;
    rebased[i] = { value, version };
  }
  return changed ? rebased : entries;
}

/**
 * Materialize any stale dormant snapshots in stack order against `present`, apply `transform` to every snapshot,
 * and reset `remote` to `emptyRemote`. Used for rare layout-dependent or stash transforms.
 */
export function rebaseVersioned<T, R>(
  history: VersionedHistory<T, R>,
  transform: (snapshot: T) => T,
  reconcile: ReconcileSnapshot<T, R>,
  emptyRemote: R,
): VersionedHistory<T, R> {
  const past = rebaseDormant("past", history, transform, reconcile);
  const future = rebaseDormant("future", history, transform, reconcile);
  const present = transform(history.present);
  if (present === history.present && past === history.past && future === history.future && history.remote === emptyRemote) {
    return history;
  }
  return { past, present, future, version: history.version, remote: emptyRemote };
}
