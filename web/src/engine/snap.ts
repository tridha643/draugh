import type { ArrowBinding, BindTargetKind, Board, Bounds, InkShape, Point, SnapAnchor } from "../types";
import { SNAP_ANCHORS } from "../types";
import { boundsCenter, isClosedShape, lineEndpoints, moveEndpoint, rotatePoint, shapeBounds } from "./rigging";

/** Magnetic reach around a target's outline, in screen px (divide by zoom for world units). */
export const SNAP_RADIUS_PX = 28;

type Outline = "rect" | "diamond" | "ellipse";

/** Anything a line or arrow endpoint can glue to, in world space; `bounds` is unrotated. */
export interface SnapTarget {
  readonly kind: BindTargetKind;
  readonly id: string;
  readonly bounds: Bounds;
  readonly rotation: number;
  readonly outline: Outline;
}

export interface SnapHit {
  readonly target: SnapTarget;
  readonly anchor: SnapAnchor;
  readonly point: Point;
}

export type LineInk = Extract<InkShape, { x1: number }> & { readonly kind: "line" | "arrow" };
export type LineEnd = "start" | "end";

export const isLineInk = (s: InkShape): s is LineInk => s.kind === "line" || s.kind === "arrow";

const BINDING_KEY = { start: "startBinding", end: "endBinding" } as const;

/** Direction of each anchor from the center, in half-extents. */
const ANCHOR_DIR: Readonly<Record<SnapAnchor, Point>> = {
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
  nw: { x: -1, y: -1 },
};

/** Diagonal ports sit on the outline: box corners, the 45° point of an ellipse, the midpoint of a diamond side. */
const DIAGONAL_REACH: Readonly<Record<Outline, number>> = { rect: 1, ellipse: Math.SQRT1_2, diamond: 0.5 };

export const targetKey = (kind: BindTargetKind, id: string): string => `${kind}:${id}`;
const keyOf = (t: Pick<SnapTarget, "kind" | "id">): string => targetKey(t.kind, t.id);
const bindingKey = (b: ArrowBinding): string => targetKey(b.targetKind, b.targetId);

/** World point of one perimeter port, honoring the target's rotation. */
export function portPoint(t: SnapTarget, anchor: SnapAnchor): Point {
  const dir = ANCHOR_DIR[anchor];
  const reach = dir.x !== 0 && dir.y !== 0 ? DIAGONAL_REACH[t.outline] : 1;
  const c = boundsCenter(t.bounds);
  const p = { x: c.x + (dir.x * reach * t.bounds.w) / 2, y: c.y + (dir.y * reach * t.bounds.h) / 2 };
  return rotatePoint(p, c, t.rotation);
}

export const snapPorts = (t: SnapTarget): readonly { readonly anchor: SnapAnchor; readonly point: Point }[] =>
  SNAP_ANCHORS.map((anchor) => ({ anchor, point: portPoint(t, anchor) }));

/** Distance from `p` to the target: 0 inside a card or shape; frames only bind from their outline. */
function distanceTo(t: SnapTarget, p: Point): number {
  const b = t.bounds;
  let qx = p.x;
  let qy = p.y;
  if (t.rotation !== 0) {
    const q = rotatePoint(p, boundsCenter(b), -t.rotation);
    qx = q.x;
    qy = q.y;
  }
  const dx = Math.max(b.x - qx, 0, qx - (b.x + b.w));
  const dy = Math.max(b.y - qy, 0, qy - (b.y + b.h));
  const outside = Math.hypot(dx, dy);
  if (t.kind !== "frame" || outside > 0) return outside;
  return Math.min(qx - b.x, b.x + b.w - qx, qy - b.y, b.y + b.h - qy);
}

function nearestPort(t: SnapTarget, p: Point): SnapHit {
  let bestAnchor: SnapAnchor = SNAP_ANCHORS[0]!;
  let bestPoint = portPoint(t, bestAnchor);
  let bestD = Math.hypot(bestPoint.x - p.x, bestPoint.y - p.y);
  for (let i = 1; i < SNAP_ANCHORS.length; i++) {
    const anchor = SNAP_ANCHORS[i]!;
    const point = portPoint(t, anchor);
    const d = Math.hypot(point.x - p.x, point.y - p.y);
    if (d < bestD) {
      bestAnchor = anchor;
      bestPoint = point;
      bestD = d;
    }
  }
  return { target: t, anchor: bestAnchor, point: bestPoint };
}

/** Pre-indexed snap targets with flat AABBs and lookup map, built once per drag instead of per pointer frame. */
export interface SnapTargetIndex {
  readonly targets: readonly SnapTarget[];
  readonly byKey: ReadonlyMap<string, SnapTarget>;
  readonly minX: Float64Array;
  readonly maxX: Float64Array;
  readonly minY: Float64Array;
  readonly maxY: Float64Array;
  readonly area: Float64Array;
  readonly keys: readonly string[];
}

export function createSnapTargetIndex(targets: readonly SnapTarget[]): SnapTargetIndex {
  const n = targets.length;
  const minX = new Float64Array(n);
  const maxX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxY = new Float64Array(n);
  const area = new Float64Array(n);
  const keys = new Array<string>(n);
  const byKey = new Map<string, SnapTarget>();
  for (let i = 0; i < n; i++) {
    const t = targets[i]!;
    const b = t.bounds;
    const key = keyOf(t);
    keys[i] = key;
    byKey.set(key, t);
    area[i] = b.w * b.h;
    if (t.rotation === 0) {
      minX[i] = b.x;
      maxX[i] = b.x + b.w;
      minY[i] = b.y;
      maxY[i] = b.y + b.h;
    } else {
      // Conservative bounding radius for rotated targets so AABB rejection is exact and allocation-free.
      const cx = b.x + b.w * 0.5;
      const cy = b.y + b.h * 0.5;
      const r = Math.hypot(b.w, b.h) * 0.5;
      minX[i] = cx - r;
      maxX[i] = cx + r;
      minY[i] = cy - r;
      maxY[i] = cy + r;
    }
  }
  return { targets, byKey, minX, maxX, minY, maxY, area, keys };
}

/** Fast indexed counterpart of `findSnap`: skips distant targets via flat AABB bounds with zero allocations. */
export function findSnapIndexed(p: Point, index: SnapTargetIndex, threshold: number, exclude: string | null = null): SnapHit | null {
  let best: SnapTarget | null = null;
  let bestD = Infinity;
  let bestArea = Infinity;
  const px = p.x;
  const py = p.y;
  const { targets, minX, maxX, minY, maxY, area, keys } = index;
  for (let i = 0; i < targets.length; i++) {
    const reach = bestD < threshold ? bestD : threshold;
    if (px < minX[i]! - reach || px > maxX[i]! + reach || py < minY[i]! - reach || py > maxY[i]! + reach) continue;
    if (exclude !== null && keys[i] === exclude) continue;
    const t = targets[i]!;
    const d = distanceTo(t, p);
    const a = area[i]!;
    if (d > threshold || d > bestD || (d === bestD && a >= bestArea)) continue;
    best = t;
    bestD = d;
    bestArea = a;
  }
  return best ? nearestPort(best, p) : null;
}

/**
 * The nearest target within `threshold` world units of `p` (ties go to the smaller item, so a card beats the
 * frame around it) and its port closest to `p`; null when nothing is in range. `exclude` is a `targetKey`.
 */
export function findSnap(p: Point, targets: readonly SnapTarget[], threshold: number, exclude: string | null = null): SnapHit | null {
  let best: SnapTarget | null = null;
  let bestD = Infinity;
  let bestArea = Infinity;
  for (const t of targets) {
    if (exclude !== null && keyOf(t) === exclude) continue;
    if (t.rotation === 0) {
      const reach = bestD < threshold ? bestD : threshold;
      const b = t.bounds;
      if (p.x < b.x - reach || p.x > b.x + b.w + reach || p.y < b.y - reach || p.y > b.y + b.h + reach) continue;
    }
    const d = distanceTo(t, p);
    const area = t.bounds.w * t.bounds.h;
    if (d > threshold || d > bestD || (d === bestD && area >= bestArea)) continue;
    best = t;
    bestD = d;
    bestArea = area;
  }
  return best ? nearestPort(best, p) : null;
}

/** Every card, grouping frame, closed ink shape, and non-empty textbox on the board, as snap targets. */
export function snapTargets(board: Pick<Board, "cards" | "frames" | "ink">): SnapTarget[] {
  const out: SnapTarget[] = board.cards.map((c) => ({ kind: "card", id: c.id, bounds: c.frame, rotation: 0, outline: "rect" }));
  for (const f of board.frames) out.push({ kind: "frame", id: f.id, bounds: f, rotation: 0, outline: "rect" });
  for (const s of board.ink) {
    if (isClosedShape(s)) out.push({ kind: "shape", id: s.id, bounds: shapeBounds(s), rotation: s.rotation ?? 0, outline: s.kind });
    else if (s.kind === "text" && s.text.trim().length > 0) {
      out.push({ kind: "shape", id: s.id, bounds: shapeBounds(s), rotation: s.rotation ?? 0, outline: "rect" });
    }
  }
  return out;
}

/** Targets whose key is in `moved`, translated by (dx, dy): where they sit mid-drag. */
export function shiftTargets(targets: readonly SnapTarget[], moved: ReadonlySet<string>, dx: number, dy: number): SnapTarget[] {
  return targets.map((t) => (moved.has(keyOf(t)) ? { ...t, bounds: { ...t.bounds, x: t.bounds.x + dx, y: t.bounds.y + dy } } : t));
}

export const targetMap = (targets: readonly SnapTarget[]): ReadonlyMap<string, SnapTarget> => new Map(targets.map((t) => [keyOf(t), t]));

export const bindingFor = (hit: SnapHit): ArrowBinding => ({ targetKind: hit.target.kind, targetId: hit.target.id, anchor: hit.anchor });

export const lineEnd = (line: LineInk, end: LineEnd): Point => lineEndpoints(line)[end];

/** Line with one endpoint at the hit's port (or `p` when nothing is in range), glued to that port or loose. */
export function placeEndpoint<S extends LineInk>(line: S, end: LineEnd, p: Point, hit: SnapHit | null): S {
  const placed: LineInk = moveEndpoint(line, end, hit ? hit.point : p);
  const { [BINDING_KEY[end]]: _old, ...moved } = placed;
  return (hit ? { ...moved, [BINDING_KEY[end]]: bindingFor(hit) } : moved) as S;
}

/** Target key the other endpoint is glued to, so one line never binds both ends to the same item. */
export const otherEndKey = (line: LineInk, end: LineEnd): string | null => {
  const other = line[BINDING_KEY[end === "start" ? "end" : "start"]];
  return other ? bindingKey(other) : null;
};

/**
 * A line that moved on its own: each endpoint re-snaps to a port in range or comes loose, except endpoints glued to
 * an item in `carried` (it moved along, so the binding holds). Returns the new line and the live hits.
 */
export function snapLineEnds<S extends LineInk>(
  line: S,
  targets: readonly SnapTarget[] | SnapTargetIndex,
  threshold: number,
  carried: ReadonlySet<string>,
): { line: S; hits: SnapHit[] } {
  let out = line;
  const hits: SnapHit[] = [];
  const indexed = !Array.isArray(targets);
  for (const end of ["start", "end"] as const) {
    const held = out[BINDING_KEY[end]];
    if (held && carried.has(bindingKey(held))) continue;
    const p = lineEnd(out, end);
    const hit = indexed
      ? findSnapIndexed(p, targets as SnapTargetIndex, threshold, otherEndKey(out, end))
      : findSnap(p, targets as readonly SnapTarget[], threshold, otherEndKey(out, end));
    if (hit) hits.push(hit);
    out = placeEndpoint(out, end, p, hit);
  }
  return { line: out, hits };
}

interface EndState {
  readonly point: Point;
  readonly binding?: ArrowBinding;
}

type TargetGetter = (key: string) => SnapTarget | undefined;

function followEndLookup(binding: ArrowBinding | undefined, getTarget: TargetGetter, current: Point): EndState {
  const t = binding ? getTarget(bindingKey(binding)) : undefined;
  return t && binding ? { point: portPoint(t, binding.anchor), binding } : { point: current };
}

const samePoint = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;

/** A bound line re-laid onto its targets' ports; bindings to items that no longer exist are dropped. */
function followLineLookup(s: LineInk, getTarget: TargetGetter): LineInk {
  if (!s.startBinding && !s.endBinding) return s;
  const ends = lineEndpoints(s);
  const a = followEndLookup(s.startBinding, getTarget, ends.start);
  const b = followEndLookup(s.endBinding, getTarget, ends.end);
  if (a.binding === s.startBinding && b.binding === s.endBinding && samePoint(a.point, ends.start) && samePoint(b.point, ends.end)) return s;
  // Bake any rotation into the endpoints (and curve) first, then shift the curve by the mean endpoint motion.
  const unrotated: LineInk = s.rotation ? moveEndpoint(s, "start", ends.start) : s;
  const { startBinding: _a, endBinding: _b, ...baked } = unrotated;
  const shift = { x: (a.point.x - ends.start.x + b.point.x - ends.end.x) / 2, y: (a.point.y - ends.start.y + b.point.y - ends.end.y) / 2 };
  return {
    ...baked,
    x1: a.point.x,
    y1: a.point.y,
    x2: b.point.x,
    y2: b.point.y,
    ...(baked.curve ? { curve: { x: baked.curve.x + shift.x, y: baked.curve.y + shift.y } } : {}),
    ...(a.binding ? { startBinding: a.binding } : {}),
    ...(b.binding ? { endBinding: b.binding } : {}),
  };
}

/** Re-lay only a pre-filtered list of bound lines against a pre-indexed target map with an inline (dx, dy) shift for `carried`. */
export function followLinesShifted(
  lines: readonly LineInk[],
  baseMap: ReadonlyMap<string, SnapTarget>,
  carried: ReadonlySet<string>,
  dx: number,
  dy: number,
): LineInk[] {
  const getTarget: TargetGetter = (key) => {
    const t = baseMap.get(key);
    if (!t) return undefined;
    if (!carried.has(key) || (dx === 0 && dy === 0)) return t;
    return { ...t, bounds: { x: t.bounds.x + dx, y: t.bounds.y + dy, w: t.bounds.w, h: t.bounds.h } };
  };
  return lines.map((line) => followLineLookup(line, getTarget));
}

/** Re-lay only a pre-filtered list of bound lines against a target map (with optional overrides for resized/rotated targets). */
export function followLinesWithOverrides(
  lines: readonly LineInk[],
  baseMap: ReadonlyMap<string, SnapTarget>,
  overrides: ReadonlyMap<string, SnapTarget>,
): LineInk[] {
  const getTarget: TargetGetter = (key) => overrides.get(key) ?? baseMap.get(key);
  return lines.map((line) => followLineLookup(line, getTarget));
}

/** Ink with every bound endpoint glued to its target's port; `skip` ids stay as they are. Same array when nothing moves. */
export function followBindings(ink: readonly InkShape[], targets: ReadonlyMap<string, SnapTarget>, skip?: ReadonlySet<string>): readonly InkShape[] {
  let changed = false;
  const getTarget: TargetGetter = (key) => targets.get(key);
  const out = ink.map((s) => {
    if (!isLineInk(s) || skip?.has(s.id)) return s;
    const next = followLineLookup(s, getTarget);
    if (next !== s) changed = true;
    return next;
  });
  return changed ? out : ink;
}

const isBound = (s: InkShape): boolean => isLineInk(s) && (s.startBinding !== undefined || s.endBinding !== undefined);

/** Ids of lines not in `skip` with an endpoint glued to one of the `carried` target keys. */
export function boundFollowers(ink: readonly InkShape[], carried: ReadonlySet<string>, skip: ReadonlySet<string>): string[] {
  return ink.flatMap((s) => {
    if (!isLineInk(s) || skip.has(s.id)) return [];
    const glued = [s.startBinding, s.endBinding].some((b) => b !== undefined && carried.has(bindingKey(b)));
    return glued ? [s.id] : [];
  });
}

/** The board invariant: every bound endpoint sits on its target's port, and no binding points at a missing item. */
export function resolveBindings(board: Board): Board {
  if (!board.ink.some(isBound)) return board;
  const ink = followBindings(board.ink, targetMap(snapTargets(board)));
  return ink === board.ink ? board : { ...board, ink };
}

/** Lines moved as part of a selection: endpoints glued to items that moved along keep their binding, the rest re-snap or come loose. */
export function rebindMovedLines(board: Board, lineIds: ReadonlySet<string>, carried: ReadonlySet<string>, threshold: number): Board {
  if (lineIds.size === 0) return board;
  const targets = snapTargets(board);
  const ink = board.ink.map((s) => (lineIds.has(s.id) && isLineInk(s) ? snapLineEnds(s, targets, threshold, carried).line : s));
  return { ...board, ink };
}
