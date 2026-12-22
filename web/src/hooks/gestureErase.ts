import { deleteFrame } from "../engine/canvasFrames";
import { deleteInk, eraseAt } from "../engine/eraseInk";
import type { Gesture, GestureContext } from "./gestureTypes";
import { ERASE_PX } from "./pointerThresholds";

export function applyEraseFrame(
  ctx: GestureContext,
  gesture: Extract<Gesture, { kind: "erase" }>,
): void {
  const radius = ERASE_PX / ctx.camera.z;
  let result = gesture.result;
  for (const point of gesture.trail) {
    result = eraseAt(result, point, radius, { from: gesture.last, visual: gesture.visual });
    gesture.last = point;
  }
  gesture.trail.length = 0;
  if (result === gesture.result) return;
  gesture.result = result;
  ctx.state.setDraft(result);
}
export function commitEraseGesture(
  ctx: GestureContext,
  { base, result }: Extract<Gesture, { kind: "erase" }>,
): void {
  const kept = new Set([...result.ink, ...result.frames].map((item) => item.id));
  const erasedInk = base.ink.filter((shape) => !kept.has(shape.id)).map((shape) => shape.id);
  const erasedFrames = base.frames.filter((frame) => !kept.has(frame.id));
  const next = deleteInk(ctx.state.present(), new Set(erasedInk));
  ctx.state.commitBoard(erasedFrames.reduce((board, frame) => deleteFrame(board, frame.id), next));
}
