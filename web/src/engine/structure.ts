import { boundsCenter, rotatedShapeBounds } from "./riggingGeometry";
import type { ArrowBinding, Board, CanvasFrame, InkShape } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";

type Item = InkShape | CanvasFrame;

/** The overlap of two boxes; width or height is 0 when they do not overlap. */
export function boundsIntersection(a: Bounds, b: Bounds): Bounds {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
    h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y),
  };
}

/** Whether the point is in the box, edges included. No box means no clip, so every point is inside. */
export function isInsideBox(box: Bounds | undefined, p: Point): boolean {
  return (
    !box || (box.w > 0 && box.h > 0 && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h)
  );
}

interface FrameState {
  /** Intersection of this frame and its clipping ancestors, in world coordinates. */
  readonly clip?: Bounds;
  readonly lock?: string;
  readonly depth: number;
}

const root: FrameState = { depth: 0 };
const indices = new WeakMap<readonly CanvasFrame[], ReadonlyMap<string, FrameState>>();

/** Absolute coordinates make nesting independent of paint order. Guard against cycles in old snapshots. */
export function frameIndex(frames: readonly CanvasFrame[]): ReadonlyMap<string, FrameState> {
  const cached = indices.get(frames);
  if (cached) return cached;
  const byId = new Map(frames.map((f) => [f.id, f]));
  const index = new Map<string, FrameState>();
  for (const frame of frames) {
    const path: CanvasFrame[] = [];
    let f: CanvasFrame | undefined = frame;
    while (f && !index.has(f.id)) {
      path.push(f);
      index.set(f.id, root);
      f = f.parentId ? byId.get(f.parentId) : undefined;
    }
    let parent = (f && index.get(f.id)) ?? root;
    for (const child of path.reverse()) {
      parent = {
        clip: child.clip === false ? parent.clip : parent.clip ? boundsIntersection(parent.clip, child) : child,
        lock: parent.lock ?? (child.locked ? child.id : undefined),
        depth: parent.depth + 1,
      };
      index.set(child.id, parent);
    }
  }
  indices.set(frames, index);
  return index;
}

export function parentState(frames: readonly CanvasFrame[], item: Item): FrameState {
  return item.parentId ? (frameIndex(frames).get(item.parentId) ?? root) : root;
}

/** Whether the shape or frame is locked itself or sits in a locked frame. */
export function isItemLocked(frames: readonly CanvasFrame[], item: Item): boolean {
  return !!(item.locked || parentState(frames, item).lock);
}

/** Place new ink or a nested frame in the deepest visible, unlocked container under its center. */
export function parentAt(
  frames: readonly CanvasFrame[],
  at: Point,
  opts: { exclude?: ReadonlySet<string>; enclose?: Bounds } = {},
): string | undefined {
  let parent: string | undefined;
  let depth = 0;
  const index = frameIndex(frames);
  for (const f of frames) {
    if (opts.exclude?.has(f.id) || !isInsideBox(f, at) || (opts.enclose && !boundsEnclose(f, opts.enclose))) continue;
    const state = index.get(f.id)!;
    if (!state.lock && state.depth >= depth && isInsideBox(state.clip, at)) {
      depth = state.depth;
      parent = f.id;
    }
  }
  return parent;
}

/** Whether `box` lies fully inside `frame`; shared edges count. */
export function boundsEnclose(frame: Bounds, box: Bounds): boolean {
  return (
    box.x >= frame.x && box.y >= frame.y && box.x + box.w <= frame.x + frame.w && box.y + box.h <= frame.y + frame.h
  );
}

/** A connector crossing two frames stays visible between both of them. */
export function inkParent(frames: readonly CanvasFrame[], shape: InkShape): string | undefined {
  if (shape.cardId) return undefined;
  const bounds = rotatedShapeBounds(shape);
  const connector = shape.kind === "arrow" || shape.kind === "line";
  return parentAt(frames, boundsCenter(bounds), { enclose: connector ? bounds : undefined });
}

/** Frame `id` itself plus every frame nested under it, at any depth. */
export function frameDescendants(frames: readonly CanvasFrame[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const f of frames) {
    if (!f.parentId) continue;
    const siblings = children.get(f.parentId) ?? [];
    siblings.push(f.id);
    children.set(f.parentId, siblings);
  }
  const ids = new Set([id]);
  for (const parent of ids) for (const child of children.get(parent) ?? []) ids.add(child);
  return ids;
}

export function expandGroups(ink: readonly InkShape[], ids: ReadonlySet<string>): ReadonlySet<string> {
  const groups = new Set<string>();
  for (const s of ink) if (ids.has(s.id) && s.groupId) groups.add(s.groupId);
  if (!groups.size) return ids;
  const result = new Set(ids);
  for (const s of ink) if (s.groupId && groups.has(s.groupId)) result.add(s.id);
  return result;
}

/** Never move or reshape part of a locked group. Locked ink can still be picked to unlock it. */
export function editableInk(board: Board, ids: ReadonlySet<string>): ReadonlySet<string> {
  const expanded = expandGroups(board.ink, ids);
  const blocked = new Set<string>();
  for (const s of board.ink) if (expanded.has(s.id) && isItemLocked(board.frames, s)) blocked.add(s.id);
  if (!blocked.size) return expanded;
  const excluded = expandGroups(board.ink, blocked);
  return new Set([...expanded].filter((id) => !excluded.has(id)));
}

export type StructureAction = "group" | "ungroup" | "lock" | "clip";

export function changeStructure(
  board: Board,
  ids: ReadonlySet<string>,
  frameId: string | null,
  action: StructureAction,
  newGroup: () => string,
): Board {
  const frame = board.frames.find((f) => f.id === frameId);
  if (frame) {
    if (parentState(board.frames, frame).lock) return board;
    if (action !== "lock" && (action !== "clip" || frame.locked)) return board;
    const patch = action === "lock" ? { locked: !frame.locked } : { clip: frame.clip === false };
    return { ...board, frames: board.frames.map((f) => (f === frame ? { ...f, ...patch } : f)) };
  }
  if (!ids.size || action === "clip") return board;
  const expanded = expandGroups(board.ink, ids);
  const selected = board.ink.filter((s) => expanded.has(s.id));
  if (!selected.length || selected.some((s) => parentState(board.frames, s).lock)) return board;
  const anyLocked = selected.some((s) => s.locked);
  if (action !== "lock" && anyLocked) return board;
  if (action === "group" && selected.length < 2) return board;
  if (action === "ungroup" && !selected.some((s) => s.groupId)) return board;
  const patch = action === "lock" ? { locked: !anyLocked } : { groupId: action === "group" ? newGroup() : undefined };
  return { ...board, ink: board.ink.map((s) => (expanded.has(s.id) ? { ...s, ...patch } : s)) };
}

/** A copied group needs a fresh identity and arrows bound to its own members. */
export function relinkCopies(
  ink: readonly InkShape[],
  selected: ReadonlySet<string>,
  copied: readonly string[],
  newGroup: () => string,
): readonly InkShape[] {
  const groups = new Map<string, string>();
  const ids = new Map<string, string>();
  const start = ink.length - copied.length;
  for (let i = 0; i < start; i++) {
    const original = ink[i]!;
    if (selected.has(original.id)) ids.set(original.id, copied[ids.size]!);
  }
  const remap = (binding: ArrowBinding): ArrowBinding =>
    binding.targetKind === "shape" && ids.has(binding.targetId)
      ? { ...binding, targetId: ids.get(binding.targetId)! }
      : binding;
  return ink.map((shape, i) => {
    if (i < start) return shape;
    const copy = { ...shape };
    if (shape.groupId) {
      const groupId = groups.get(shape.groupId) ?? newGroup();
      groups.set(shape.groupId, groupId);
      copy.groupId = groupId;
    }
    if ("x1" in copy) {
      if (copy.startBinding) copy.startBinding = remap(copy.startBinding);
      if (copy.endBinding) copy.endBinding = remap(copy.endBinding);
    }
    return copy;
  });
}
