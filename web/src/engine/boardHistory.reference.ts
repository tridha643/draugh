/** The plain undo stack: it rebases every snapshot eagerly, so tests and models can check `VersionedHistory` against it. */
import { HISTORY_LIMIT } from "./boardHistory";
import { mapPreservingIdentity } from "./mapPreservingIdentity";

export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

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
