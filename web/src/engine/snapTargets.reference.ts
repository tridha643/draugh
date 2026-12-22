import { targetKey, type SnapTarget } from "./snapTargets";

export function shiftTargets(targets: readonly SnapTarget[], moved: ReadonlySet<string>, dx: number, dy: number): SnapTarget[] {
  return targets.map((t) => (moved.has(targetKey(t.kind, t.id)) ? { ...t, bounds: { ...t.bounds, x: t.bounds.x + dx, y: t.bounds.y + dy } } : t));
}
