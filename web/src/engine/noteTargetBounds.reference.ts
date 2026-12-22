import type { MarkTargetRef } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { targetLookup, type TargetBoard } from "./noteTargetBounds";

export const targetBoundsOf = (board: TargetBoard, ref: MarkTargetRef): Bounds | null => targetLookup(board)(ref);
