import { targetKey, type SnapTarget } from "./snap";

/** Targets whose key is in `moved`, translated by (dx, dy): where they sit mid-drag. */
export function shiftTargets(targets: readonly SnapTarget[], moved: ReadonlySet<string>, dx: number, dy: number): SnapTarget[] {
  return targets.map((t) => (moved.has(targetKey(t.kind, t.id)) ? { ...t, bounds: { ...t.bounds, x: t.bounds.x + dx, y: t.bounds.y + dy } } : t));
}
