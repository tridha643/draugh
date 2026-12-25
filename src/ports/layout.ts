import type { PatchFrameRequest } from "../domain/api.ts";
import type { InstanceId } from "../domain/board-ids.ts";
import type { Frame } from "../domain/board.ts";
import { acceptsLayout } from "../domain/layout-guard.ts";
import { ConflictError } from "./errors.ts";

export const layoutConflict = (guard: PatchFrameRequest["layoutGuard"], instance: InstanceId, seq: number) =>
  acceptsLayout(guard, instance, seq)
    ? null
    : new ConflictError({ message: "Layout changed", currentBaseVersion: null });

export function placedFrame(
  previous: Frame,
  { edges: _edges, layoutGuard: _guard, reason: _reason, ...patch }: PatchFrameRequest,
): Frame {
  const lock = patch.h !== undefined && patch.heightMode === undefined ? { heightMode: "fixed" as const } : {};
  return { ...previous, ...patch, ...lock };
}
