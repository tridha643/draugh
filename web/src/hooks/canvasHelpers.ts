import type { SnapHit } from "../engine/snap";
import { targetKey } from "../engine/snapTargets";


export function snapHitsKey(hits: readonly SnapHit[]): string {
  return hits.map((hit) => `${targetKey(hit.target.kind, hit.target.id)}:${hit.anchor}`).join("|");
}
