import { useSyncExternalStore } from "react";

let missing: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function markSnapshot(cardId: string, isMissing: boolean): void {
  if (missing.has(cardId) === isMissing) return;
  const next = new Set(missing);
  if (isMissing) next.add(cardId);
  else next.delete(cardId);
  missing = next;
  for (const listener of listeners) listener();
}

export const useMissingSnapshots = (): ReadonlySet<string> => useSyncExternalStore(subscribe, () => missing);
