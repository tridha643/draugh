import type { Bounds } from "../../../src/domain/geo";
import { createSnapIndex, snapMoveIndexed, type SnapResult } from "./interaction";

/** `snapMoveIndexed` with a fresh index per call, so nothing carries over between drag frames. */
export function snapMove(moving: Bounds, targets: readonly Bounds[], threshold: number): SnapResult {
  if (targets.length === 0) return { dx: 0, dy: 0, guides: [] };
  return snapMoveIndexed(moving, createSnapIndex(targets), threshold);
}
