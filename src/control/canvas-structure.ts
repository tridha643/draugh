import { Effect } from "effect";
import type { MutateCanvasRequest } from "../domain/api.ts";
import type { CanvasFrame, CanvasShape } from "../domain/board.ts";
import type { Point } from "../domain/geo.ts";
import type { Scene } from "../domain/placement.ts";
import { BadRequestError } from "../ports/errors.ts";
import { translatedShape } from "./canvas-edit.ts";

type Item = CanvasShape | CanvasFrame;
const invalid = (id: string, reason: string) =>
  new BadRequestError({ message: `${id}: ${reason}`, issues: [{ path: id, message: reason }] });

/** Containment is explicit. Absolute coordinates keep old, unparented boards unchanged. */
export const validateParents = Effect.fn(function* (frames: readonly CanvasFrame[], ink: readonly CanvasShape[]) {
  const parents = new Map(frames.map((f) => [f.id, f.parentId]));
  for (const item of [...frames, ...ink]) {
    const seen = new Set<string>();
    let id = item.parentId;
    while (id !== undefined) {
      if (!parents.has(id)) return yield* invalid(item.id, "missing parent frame");
      if (seen.has(id)) return yield* invalid(item.id, "frame cycle");
      seen.add(id);
      id = parents.get(id);
    }
  }
});

const lockedItem = <T extends Item>(
  before: readonly T[],
  after: readonly T[],
  frames: ReadonlyMap<string, CanvasFrame>,
) => {
  const byId = new Map(after.map((item) => [item.id, item]));
  return before.find((item) => {
    const next = byId.get(item.id);
    if (next === item) return false;
    if (item.locked && next?.locked !== false) return true;
    let parent = item.parentId;
    while (parent) {
      const f = frames.get(parent);
      if (f?.locked) return true;
      parent = f?.parentId;
    }
    return false;
  });
};

/** Removing a container lifts its children to the nearest surviving ancestor. */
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

export function freeOrphan<T extends Item>(item: T, frames: ReadonlySet<string>): T {
  if (!item.parentId || frames.has(item.parentId)) return item;
  const copy = { ...item };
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
  const old = new Map(board.canvasFrames.map((f) => [f.id, f]));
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
  const blocked = lockedItem(board.canvasFrames, result.frames, old) ?? lockedItem(board.canvasShapes, result.ink, old);
  if (blocked) return yield* invalid(blocked.id, "unlock before editing");
  return result;
});
