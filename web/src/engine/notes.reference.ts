import type { Bounds, MarkTargetRef } from "../types";
import { targetLookup, type TargetBoard } from "./notes";

/** One uncached `targetLookup`, so each ref resolves on its own. */
export const targetBoundsOf = (board: TargetBoard, ref: MarkTargetRef): Bounds | null => targetLookup(board)(ref);
