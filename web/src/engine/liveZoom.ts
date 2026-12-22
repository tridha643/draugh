export interface LiveZoom {
  readonly get: () => number;
  readonly set: (z: number) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createLiveZoom(initial: number): LiveZoom {
  let z = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => z,
    set: (next) => {
      if (next === z || !(next > 0)) return;
      z = next;
      for (const l of listeners) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
