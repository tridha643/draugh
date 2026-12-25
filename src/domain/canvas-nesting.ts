import type { CanvasFrame, CanvasShape } from "./canvas-shapes.ts";

export type CanvasItem = CanvasShape | CanvasFrame;

interface CanvasItems {
  readonly canvasFrames: readonly CanvasFrame[];
  readonly canvasShapes: readonly CanvasShape[];
}

interface CanvasProblem {
  readonly id: string;
  readonly reason: string;
}

export const nestingProblem = (frames: readonly CanvasFrame[], ink: readonly CanvasShape[]): CanvasProblem | null => {
  const parents = new Map(frames.map((f) => [f.id, f.parentId]));
  for (const item of [...frames, ...ink]) {
    const seen = new Set<string>();
    let id = item.parentId;
    while (id !== undefined) {
      if (!parents.has(id)) return { id: item.id, reason: "missing parent frame" };
      if (seen.has(id)) return { id: item.id, reason: "frame cycle" };
      seen.add(id);
      id = parents.get(id);
    }
  }
  return null;
};

const isInLockedFrame = (item: CanvasItem, frames: ReadonlyMap<string, CanvasFrame>): boolean => {
  const seen = new Set<string>();
  let parent = item.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const frame = frames.get(parent);
    if (frame?.locked) return true;
    parent = frame?.parentId;
  }
  return false;
};

const lockedItem = <T extends CanvasItem>(
  before: readonly T[],
  after: readonly T[],
  frames: ReadonlyMap<string, CanvasFrame>,
) => {
  const byId = new Map(after.map((item) => [item.id, item]));
  return before.find((item) => {
    const next = byId.get(item.id);
    if (next === item) return false;
    return (item.locked && next?.locked !== false) || isInLockedFrame(item, frames);
  });
};

export const lockProblem = (before: CanvasItems, after: CanvasItems): CanvasProblem | null => {
  const frames = new Map(before.canvasFrames.map((f) => [f.id, f]));
  const blocked =
    lockedItem(before.canvasFrames, after.canvasFrames, frames) ??
    lockedItem(before.canvasShapes, after.canvasShapes, frames);
  return blocked ? { id: blocked.id, reason: "unlock before editing" } : null;
};

export function freeOrphan<T extends CanvasItem>(item: T, frames: ReadonlySet<string>): T {
  if (!item.parentId || frames.has(item.parentId)) return item;
  const copy = { ...item };
  Reflect.deleteProperty(copy, "parentId");
  return copy;
}
