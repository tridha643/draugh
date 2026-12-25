import { Effect } from "effect";
import type { MutateCanvasRequest } from "../domain/api.ts";
import type { CanvasFrame, CanvasShape } from "../domain/canvas-shapes.ts";
import { type CanvasItem as Item, lockProblem, nestingProblem } from "../domain/canvas-nesting.ts";
import type { Point } from "../domain/geo.ts";
import type { Scene } from "../domain/placement.ts";
import { BadRequestError } from "../ports/errors.ts";
import { translatedShape } from "./canvas-edit.ts";

const invalid = (id: string, reason: string) =>
  new BadRequestError({ message: `${id}: ${reason}`, issues: [{ path: id, message: reason }] });

export const validateParents = (frames: readonly CanvasFrame[], ink: readonly CanvasShape[]) => {
  const problem = nestingProblem(frames, ink);
  return problem === null ? Effect.void : Effect.fail(invalid(problem.id, problem.reason));
};

function lift<T extends Item>(item: T, removed: ReadonlyMap<string, CanvasFrame>): T {
  if (!item.parentId || !removed.has(item.parentId)) return item;
  const copy = { ...item };
  let id = removed.get(item.parentId)?.parentId;
  while (id && removed.has(id)) {
    id = removed.get(id)?.parentId;
  }
  if (id) return { ...copy, parentId: id };
  Reflect.deleteProperty(copy, "parentId");
  return copy;
}

type Move = { readonly id: string; readonly dx?: number; readonly dy?: number };
function moves(items: readonly Item[], patches: readonly Move[], groups: Map<string, Point>) {
  const direct = new Map<string, Point>();
  for (const patch of patches) {
    if (patch.dx === undefined && patch.dy === undefined) continue;
    const { id, dx = 0, dy = 0 } = patch;
    const prev = direct.get(id) ?? { x: 0, y: 0 };
    direct.set(id, { x: prev.x + dx, y: prev.y + dy });
  }
  for (const item of items) {
    const delta = direct.get(item.id);
    if (item.groupId && delta) groups.set(item.groupId, delta);
  }
  return direct;
}

export const arrangeCanvas = Effect.fn(function* (
  board: Pick<Scene, "canvasFrames" | "canvasShapes">,
  nextFrames: readonly CanvasFrame[],
  nextInk: readonly CanvasShape[],
  req: MutateCanvasRequest,
) {
  yield* validateParents(board.canvasFrames, board.canvasShapes);
  const removed = new Map(board.canvasFrames.filter((f) => req.deleteFrameIds?.includes(f.id)).map((f) => [f.id, f]));
  const frames = nextFrames.map((f) => lift(f, removed));
  const ink = nextInk.map((s) => lift(s, removed));
  yield* validateParents(frames, ink);

  const groups = new Map<string, Point>();
  const shapeMoves = moves(ink, req.patchShapes ?? [], groups);
  const frameMoves = moves(frames, req.patchFrames ?? [], groups);
  const parents = new Map(frames.map((f) => [f.id, f]));
  const deltaFor = (item: Item): Point | undefined => {
    if (item.groupId && groups.has(item.groupId)) return groups.get(item.groupId);
    let parent = item.parentId;
    while (parent) {
      if (frameMoves.has(parent)) return frameMoves.get(parent);
      const frame = parents.get(parent);
      if (frame?.groupId && groups.has(frame.groupId)) return groups.get(frame.groupId);
      parent = frame?.parentId;
    }
    return undefined;
  };
  const result = {
    frames: frames.map((f) => {
      const d = frameMoves.has(f.id) ? undefined : deltaFor(f);
      return d ? { ...f, x: f.x + d.x, y: f.y + d.y } : f;
    }),
    ink: ink.map((s) => {
      const d = shapeMoves.has(s.id) ? undefined : deltaFor(s);
      return d ? translatedShape(s, d.x, d.y) : s;
    }),
  };
  const blocked = lockProblem(board, { canvasFrames: result.frames, canvasShapes: result.ink });
  if (blocked) return yield* invalid(blocked.id, blocked.reason);
  return result;
});
