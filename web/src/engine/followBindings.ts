import type { Point } from "../../../src/domain/geo";
import type { ArrowBinding, Board, Card, InkShape } from "../types";
import { moveEndpoint, lineEndpoints } from "./lineHandles";
import { sameBox, samePoint } from "./planeGeometry";
import { type SnapTarget, portPoint, cardTarget, frameTarget, shapeTarget } from "./snapTargets";
import { type LineInk, isLineInk, bindingKey } from "./lineBindings";

interface EndState {
  readonly point: Point;
  readonly binding?: ArrowBinding;
}

type BindingTargetGetter = (binding: ArrowBinding) => SnapTarget | undefined;

function followEndLookup(binding: ArrowBinding | undefined, getTarget: BindingTargetGetter, current: Point): EndState {
  const t = binding ? getTarget(binding) : undefined;
  return t && binding ? { point: portPoint(t, binding.anchor), binding } : { point: current };
}

const endIsSettled = (next: EndState, binding: ArrowBinding | undefined, at: Point): boolean =>
  next.binding === binding && samePoint(next.point, at);

function followLineLookup(s: LineInk, getTarget: BindingTargetGetter): LineInk {
  if (!s.startBinding && !s.endBinding) return s;
  const ends = lineEndpoints(s);
  const a = followEndLookup(s.startBinding, getTarget, ends.start);
  const b = followEndLookup(s.endBinding, getTarget, ends.end);
  if (endIsSettled(a, s.startBinding, ends.start) && endIsSettled(b, s.endBinding, ends.end)) return s;
  return withFollowedEnds(s, ends, a, b);
}

function withFollowedEnds(s: LineInk, ends: ReturnType<typeof lineEndpoints>, a: EndState, b: EndState): LineInk {
  const unrotated: LineInk = s.rotation ? moveEndpoint(s, "start", ends.start) : s;
  const { startBinding: _a, endBinding: _b, ...baked } = unrotated;
  const shift = { x: (a.point.x - ends.start.x + b.point.x - ends.end.x) / 2, y: (a.point.y - ends.start.y + b.point.y - ends.end.y) / 2 };
  return {
    ...baked,
    x1: a.point.x,
    y1: a.point.y,
    x2: b.point.x,
    y2: b.point.y,
    ...(baked.waypoints ? { waypoints: baked.waypoints.map(({ x, y }) => ({ x: x + shift.x, y: y + shift.y })) } : {}),
    ...(baked.curve ? { curve: { x: baked.curve.x + shift.x, y: baked.curve.y + shift.y } } : {}),
    ...(a.binding ? { startBinding: a.binding } : {}),
    ...(b.binding ? { endBinding: b.binding } : {}),
  };
}

export function followLinesShifted(
  lines: readonly LineInk[],
  baseMap: ReadonlyMap<string, SnapTarget>,
  carried: ReadonlySet<string>,
  dx: number,
  dy: number,
): LineInk[] {
  const getTarget: BindingTargetGetter = (binding) => {
    const key = bindingKey(binding);
    const t = baseMap.get(key);
    if (!t) return undefined;
    if (!carried.has(key) || (dx === 0 && dy === 0)) return t;
    return { ...t, bounds: { x: t.bounds.x + dx, y: t.bounds.y + dy, w: t.bounds.w, h: t.bounds.h } };
  };
  return lines.map((line) => followLineLookup(line, getTarget));
}

export function followLinesWithOverrides(
  lines: readonly LineInk[],
  baseMap: ReadonlyMap<string, SnapTarget>,
  overrides: ReadonlyMap<string, SnapTarget>,
): LineInk[] {
  const getTarget: BindingTargetGetter = (binding) => {
    const key = bindingKey(binding);
    return overrides.get(key) ?? baseMap.get(key);
  };
  return lines.map((line) => followLineLookup(line, getTarget));
}

function followInk(ink: readonly InkShape[], getTarget: BindingTargetGetter, skip?: ReadonlySet<string>): readonly InkShape[] {
  let out: InkShape[] | null = null;
  for (let i = 0; i < ink.length; i++) {
    const s = ink[i]!;
    const next = isLineInk(s) && !skip?.has(s.id) ? followLineLookup(s, getTarget) : s;
    if (next !== s) out ??= ink.slice(0, i);
    out?.push(next);
  }
  return out ?? ink;
}

export function followInkBindings(ink: readonly InkShape[], targets: ReadonlyMap<string, SnapTarget>, skip?: ReadonlySet<string>): readonly InkShape[] {
  return followInk(ink, (binding) => targets.get(bindingKey(binding)), skip);
}

const isBound = (s: InkShape): boolean => isLineInk(s) && (s.startBinding !== undefined || s.endBinding !== undefined);

export function boundFollowers(ink: readonly InkShape[], carried: ReadonlySet<string>, skip: ReadonlySet<string>): string[] {
  return ink.flatMap((s) => {
    if (!isLineInk(s) || skip.has(s.id)) return [];
    const glued = [s.startBinding, s.endBinding].some((b) => b !== undefined && carried.has(bindingKey(b)));
    return glued ? [s.id] : [];
  });
}

function lazyTargets<T extends { readonly id: string }>(
  items: readonly T[],
  toTarget: (item: T) => SnapTarget | undefined,
): (id: string) => SnapTarget | undefined {
  let byId: Map<string, T> | undefined;
  return (id) => {
    if (!byId) {
      byId = new Map();
      for (const item of items) byId.set(item.id, item);
    }
    const item = byId.get(id);
    return item && toTarget(item);
  };
}

function lazyTargetGetter(board: Pick<Board, "cards" | "frames" | "ink">): BindingTargetGetter {
  const targetsByKind = {
    card: lazyTargets(board.cards, cardTarget),
    frame: lazyTargets(board.frames, frameTarget),
    shape: lazyTargets(board.ink, shapeTarget),
  };
  return (binding) => targetsByKind[binding.targetKind](binding.targetId);
}

export function resolveBindings(board: Board): Board {
  if (!board.ink.some(isBound)) return board;
  const ink = followInk(board.ink, lazyTargetGetter(board));
  return ink === board.ink ? board : { ...board, ink };
}

const cardMoved = (before: Card, after: Card): boolean => before.frame !== after.frame && !sameBox(before.frame, after.frame);

function cardTargetsChanged(prev: readonly Card[], next: readonly Card[]): boolean {
  if (prev === next) return false;
  if (next.length < prev.length) return true;
  if (prev.every((card, i) => card.id === next[i]!.id)) return prev.some((card, i) => cardMoved(card, next[i]!));
  const nextById = new Map(next.map((card) => [card.id, card]));
  return prev.some((card) => {
    const now = nextById.get(card.id);
    return !now || cardMoved(card, now);
  });
}

export function resolveBindingsFrom(prev: Board, next: Board): Board {
  if (prev === next) return next;
  if (next.ink === prev.ink && next.frames === prev.frames && !cardTargetsChanged(prev.cards, next.cards)) {
    return next;
  }
  return resolveBindings(next);
}
