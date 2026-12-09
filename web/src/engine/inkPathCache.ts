import type { InkShape } from "../types";

/** Top-level fields that never change a shape's path data: identity, ownership, paint, and the rotate transform. */
const NON_GEOMETRY_KEYS: ReadonlySet<string> = new Set(["id", "markId", "cardId", "sectionAnchor", "startBinding", "endBinding", "rotation", "color", "opacity"]);

/**
 * Content key for the SVG path data a shape draws. Every field outside `NON_GEOMETRY_KEYS` is part of it, so a
 * geometry field added later changes the key by default and never serves a stale path.
 */
export function inkPathKey(shape: InkShape): string {
  const geometry = Object.entries(shape)
    .filter(([key]) => !NON_GEOMETRY_KEYS.has(key))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(geometry);
}

export interface InkPathCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}

export interface InkPathCache<V> {
  /** The cached paths for `shape`, running `compute` only when no shape with the same geometry has been seen. */
  readonly get: (shape: InkShape, compute: () => V) => V;
  readonly stats: () => InkPathCacheStats;
}

/**
 * Two-level memo for generated ink paths. An identity `WeakMap` answers re-renders of the same shape object for
 * free; a bounded LRU keyed by `inkPathKey` answers shapes rebuilt with equal geometry (a board refresh, undo,
 * a recolor), so only shapes whose geometry changed pay for rough.js or perfect-freehand again. Keys are pure
 * functions of the geometry, so entries never go stale; the LRU bound only caps memory.
 */
export function createInkPathCache<V>(capacity: number): InkPathCache<V> {
  const byIdentity = new WeakMap<InkShape, V>();
  const byContent = new Map<string, V>();
  let hits = 0;
  let misses = 0;
  const get = (shape: InkShape, compute: () => V): V => {
    const same = byIdentity.get(shape);
    if (same !== undefined) {
      hits++;
      return same;
    }
    const key = inkPathKey(shape);
    const known = byContent.get(key);
    const value = known ?? compute();
    if (known === undefined) misses++;
    else hits++;
    // Re-insert so Map order tracks recency; the oldest entry is evicted past capacity.
    byContent.delete(key);
    byContent.set(key, value);
    if (byContent.size > capacity) {
      const oldest = byContent.keys().next();
      if (!oldest.done) byContent.delete(oldest.value);
    }
    byIdentity.set(shape, value);
    return value;
  };
  return { get, stats: () => ({ hits, misses, size: byContent.size }) };
}
