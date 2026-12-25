import { acceptsLayout } from "../../domain/layout-guard.ts";
import { freeOrphan, lockProblem, nestingProblem } from "../../domain/canvas-nesting.ts";
import type { CanvasFrame, CanvasShape } from "../../domain/canvas-shapes.ts";
import { MAX_CANVAS_FRAMES, MAX_CANVAS_SHAPES } from "../../domain/limits.ts";

interface Canvas {
  readonly canvasFrames: readonly CanvasFrame[];
  readonly canvasShapes: readonly CanvasShape[];
}

export const withoutOrphans = ({ canvasFrames, canvasShapes }: Canvas): Canvas => {
  const kept = new Set(canvasFrames.map((frame) => frame.id));
  return {
    canvasFrames: canvasFrames.map((frame) => freeOrphan(frame, kept)),
    canvasShapes: canvasShapes.map((shape) => freeOrphan(shape, kept)),
  };
};

export const canvasProblem = ({ canvasFrames, canvasShapes }: Canvas): string | null => {
  if (canvasShapes.length > MAX_CANVAS_SHAPES) return `a board holds at most ${MAX_CANVAS_SHAPES} canvas shapes`;
  if (canvasFrames.length > MAX_CANVAS_FRAMES) return `a board holds at most ${MAX_CANVAS_FRAMES} canvas frames`;
  const problem = nestingProblem(canvasFrames, canvasShapes);
  return problem && `${problem.id}: ${problem.reason}`;
};

export const canvasLockProblem = (before: Canvas, after: Canvas): string | null => {
  const problem = lockProblem(before, after);
  return problem && `${problem.id}: ${problem.reason}`;
};

export function layoutProblem(
  guard: Parameters<typeof acceptsLayout>[0] | null,
  caller: { instance: string },
  state: { seq: number },
) {
  return guard !== null && acceptsLayout(guard, caller.instance, state.seq) ? null : "Layout changed";
}
