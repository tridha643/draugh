import { generateKeyBetween } from "fractional-indexing";
import type { Board, Bounds, Card, Frame, InkShape, Point } from "../types";

export const SNAP_THRESHOLD_PX = 6;
export const MIN_CARD_SIZE = 48;
export const HISTORY_LIMIT = 200;

export type Corner = "nw" | "ne" | "sw" | "se";
export const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];

// ── geometry ────────────────────────────────────────────────────────────────

export function normalizeRect(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function intersects(a: Bounds, b: Bounds): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export function containsPoint(b: Bounds, p: Point): boolean {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

// ── selection & move ────────────────────────────────────────────────────────

/** Ids of every card the marquee rectangle touches. */
export function marqueeSelect(cards: readonly Card[], rect: Bounds): string[] {
  return cards.filter((c) => intersects(c.frame, rect)).map((c) => c.id);
}

/** Topmost card whose frame contains the point. */
export function cardAt(cards: readonly Card[], p: Point): Card | null {
  let hit: Card | null = null;
  for (const c of cards) {
    if (containsPoint(c.frame, p) && (hit === null || c.order > hit.order)) hit = c;
  }
  return hit;
}

export function moveCards(board: Board, ids: ReadonlySet<string>, dx: number, dy: number): Board {
  if (dx === 0 && dy === 0) return board;
  const cards = board.cards.map((c) => (ids.has(c.id) ? { ...c, frame: { ...c.frame, x: c.frame.x + dx, y: c.frame.y + dy } } : c));
  return { ...board, cards };
}

const byOrder = (a: Card, b: Card): number => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0);

/** Raise the cards above everything else with fresh fractional-index keys (no-op when already on top). */
export function bringToFront(board: Board, ids: ReadonlySet<string>): Board {
  const chosen = board.cards.filter((c) => ids.has(c.id)).sort(byOrder);
  const top = board.cards.reduce<string | null>((max, c) => (!ids.has(c.id) && (max === null || c.order > max) ? c.order : max), null);
  if (chosen.length === 0 || top === null || chosen.every((c) => c.order > top)) return board;
  let key = top;
  const raised = new Map<string, string>();
  for (const c of chosen) {
    key = generateKeyBetween(key, null);
    raised.set(c.id, key);
  }
  return { ...board, cards: board.cards.map((c) => {
    const order = raised.get(c.id);
    return order === undefined ? c : { ...c, order };
  }) };
}

/** Stack rank per card id, used as CSS z-index so DOM order (and live iframes) never move. */
export function stackRanks(cards: readonly Card[]): Map<string, number> {
  const sorted = [...cards].sort(byOrder);
  return new Map(sorted.map((c, i) => [c.id, i + 1]));
}

// ── resize ──────────────────────────────────────────────────────────────────

/** Drag one corner by (dx, dy) while the opposite corner stays pinned. */
export function resizeFrame(frame: Frame, corner: Corner, dx: number, dy: number, min = MIN_CARD_SIZE): Frame {
  const west = corner === "nw" || corner === "sw";
  const north = corner === "nw" || corner === "ne";
  const w = Math.max(min, frame.w + (west ? -dx : dx));
  const h = Math.max(min, frame.h + (north ? -dy : dy));
  return {
    x: west ? frame.x + frame.w - w : frame.x,
    y: north ? frame.y + frame.h - h : frame.y,
    w,
    h,
  };
}

export function resizeCard(board: Board, id: string, corner: Corner, dx: number, dy: number): Board {
  return { ...board, cards: board.cards.map((c) => (c.id === id ? { ...c, frame: resizeFrame(c.frame, corner, dx, dy) } : c)) };
}

// ── alignment snapping ──────────────────────────────────────────────────────

export interface Guide {
  readonly axis: "x" | "y";
  /** World coordinate of the guide line. */
  readonly at: number;
  readonly from: number;
  readonly to: number;
}

export interface SnapResult {
  readonly dx: number;
  readonly dy: number;
  readonly guides: readonly Guide[];
}

export interface SnapIndex {
  readonly count: number;
  readonly xs: Float64Array;
  readonly xMinY: Float64Array;
  readonly xMaxY: Float64Array;
  readonly ys: Float64Array;
  readonly yMinX: Float64Array;
  readonly yMaxX: Float64Array;
}

/** Pre-index stationary card bounds once at drag start so each pointermove does a zero-allocation flat scan. */
export function createSnapIndex(targets: readonly Bounds[]): SnapIndex {
  const count = targets.length * 3;
  const xs = new Float64Array(count);
  const xMinY = new Float64Array(count);
  const xMaxY = new Float64Array(count);
  const ys = new Float64Array(count);
  const yMinX = new Float64Array(count);
  const yMaxX = new Float64Array(count);
  for (let i = 0; i < targets.length; i++) {
    const b = targets[i];
    if (!b) continue;
    const base = i * 3;
    const x2 = b.x + b.w;
    const y2 = b.y + b.h;
    xs[base] = b.x;
    xs[base + 1] = b.x + b.w * 0.5;
    xs[base + 2] = x2;
    xMinY[base] = xMinY[base + 1] = xMinY[base + 2] = b.y;
    xMaxY[base] = xMaxY[base + 1] = xMaxY[base + 2] = y2;
    ys[base] = b.y;
    ys[base + 1] = b.y + b.h * 0.5;
    ys[base + 2] = y2;
    yMinX[base] = yMinX[base + 1] = yMinX[base + 2] = b.x;
    yMaxX[base] = yMaxX[base + 1] = yMaxX[base + 2] = x2;
  }
  return { count, xs, xMinY, xMaxY, ys, yMinX, yMaxX };
}

export function snapMoveIndexed(moving: Bounds, index: SnapIndex, threshold: number): SnapResult {
  const mx0 = moving.x;
  const mx1 = moving.x + moving.w * 0.5;
  const mx2 = moving.x + moving.w;
  const my0 = moving.y;
  const my1 = moving.y + moving.h * 0.5;
  const my2 = moving.y + moving.h;

  let bestDx = 0;
  let bestAbsDx = Infinity;
  let bestXAt = 0;
  let bestXIdx = -1;

  for (let i = 0; i < index.count; i++) {
    const t = index.xs[i] ?? 0;
    let d = t - mx0;
    let ad = Math.abs(d);
    if (ad <= threshold && ad < bestAbsDx) {
      bestDx = d;
      bestAbsDx = ad;
      bestXAt = t;
      bestXIdx = i;
    }
    d = t - mx1;
    ad = Math.abs(d);
    if (ad <= threshold && ad < bestAbsDx) {
      bestDx = d;
      bestAbsDx = ad;
      bestXAt = t;
      bestXIdx = i;
    }
    d = t - mx2;
    ad = Math.abs(d);
    if (ad <= threshold && ad < bestAbsDx) {
      bestDx = d;
      bestAbsDx = ad;
      bestXAt = t;
      bestXIdx = i;
    }
  }

  let bestDy = 0;
  let bestAbsDy = Infinity;
  let bestYAt = 0;
  let bestYIdx = -1;

  for (let i = 0; i < index.count; i++) {
    const t = index.ys[i] ?? 0;
    let d = t - my0;
    let ad = Math.abs(d);
    if (ad <= threshold && ad < bestAbsDy) {
      bestDy = d;
      bestAbsDy = ad;
      bestYAt = t;
      bestYIdx = i;
    }
    d = t - my1;
    ad = Math.abs(d);
    if (ad <= threshold && ad < bestAbsDy) {
      bestDy = d;
      bestAbsDy = ad;
      bestYAt = t;
      bestYIdx = i;
    }
    d = t - my2;
    ad = Math.abs(d);
    if (ad <= threshold && ad < bestAbsDy) {
      bestDy = d;
      bestAbsDy = ad;
      bestYAt = t;
      bestYIdx = i;
    }
  }

  const sx = moving.x + bestDx;
  const sy = moving.y + bestDy;
  const guides: Guide[] = [];
  if (bestXIdx !== -1) {
    guides.push({
      axis: "x",
      at: bestXAt,
      from: Math.min(sy, index.xMinY[bestXIdx] ?? sy),
      to: Math.max(sy + moving.h, index.xMaxY[bestXIdx] ?? sy + moving.h),
    });
  }
  if (bestYIdx !== -1) {
    guides.push({
      axis: "y",
      at: bestYAt,
      from: Math.min(sx, index.yMinX[bestYIdx] ?? sx),
      to: Math.max(sx + moving.w, index.yMaxX[bestYIdx] ?? sx + moving.w),
    });
  }
  return { dx: bestDx, dy: bestDy, guides };
}

/**
 * Snap a moving box's edges/centers to the nearest target edge/center within `threshold` world units.
 * Pass SNAP_THRESHOLD_PX / camera.z so the snap distance stays 6 screen pixels at any zoom.
 */
export function snapMove(moving: Bounds, targets: readonly Bounds[], threshold: number): SnapResult {
  if (targets.length === 0) return { dx: 0, dy: 0, guides: [] };
  return snapMoveIndexed(moving, createSnapIndex(targets), threshold);
}

// ── ink hit-testing & scrub eraser ──────────────────────────────────────────

export function shapeBounds(shape: InkShape): Bounds {
  switch (shape.kind) {
    case "stroke": {
      if (shape.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < shape.points.length; i++) {
        const pt = shape.points[i];
        if (!pt) continue;
        if (pt[0] < minX) minX = pt[0];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1];
        if (pt[1] > maxY) maxY = pt[1];
      }
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    case "text":
      return { x: shape.x, y: shape.y - shape.size, w: shape.text.length * shape.size * 0.5, h: shape.size * 1.25 };
    default:
      return normalizeRect({ x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 });
  }
}

function hitPolyline(points: readonly Point[], p: Point, radius: number): boolean {
  if (points.length === 1 && points[0]) return Math.hypot(p.x - points[0].x, p.y - points[0].y) <= radius;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b && distanceToSegment(p, a, b) <= radius) return true;
  }
  return false;
}

function hitEllipse(b: Bounds, p: Point, radius: number, filled: boolean): boolean {
  const rx = Math.max(1, b.w / 2);
  const ry = Math.max(1, b.h / 2);
  const nx = (p.x - (b.x + rx)) / rx;
  const ny = (p.y - (b.y + ry)) / ry;
  const d = Math.hypot(nx, ny);
  if (filled && d <= 1) return true;
  return Math.abs(d - 1) * Math.min(rx, ry) <= radius;
}

function rectOutline(b: Bounds): Point[] {
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
    { x: b.x, y: b.y },
  ];
}

export function hitTestShape(shape: InkShape, p: Point, radius: number): boolean {
  switch (shape.kind) {
    case "stroke":
      return hitPolyline(shape.points.map(([x, y]) => ({ x, y })), p, radius + shape.size / 2);
    case "text":
      return containsPoint(shapeBounds(shape), p);
    case "rect": {
      const b = shapeBounds(shape);
      return (shape.fill === true && containsPoint(b, p)) || hitPolyline(rectOutline(b), p, radius);
    }
    case "ellipse":
      return hitEllipse(shapeBounds(shape), p, radius, shape.fill === true);
    default:
      return distanceToSegment(p, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }) <= radius;
  }
}

/** Scrub eraser: drop every ink shape within `radius` of the point. Returns the same board when nothing was hit. */
export function eraseAt(board: Board, p: Point, radius: number): Board {
  const ink = board.ink.filter((s) => !hitTestShape(s, p, radius));
  return ink.length === board.ink.length ? board : { ...board, ink };
}

// ── ⌘Z / ⌘⇧Z command stack ──────────────────────────────────────────────────

export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

export const createHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });

export function commit<T>(h: History<T>, next: T, limit = HISTORY_LIMIT): History<T> {
  if (next === h.present) return h;
  return { past: [...h.past, h.present].slice(-limit), present: next, future: [] };
}

export function undo<T>(h: History<T>): History<T> {
  const prev = h.past[h.past.length - 1];
  if (prev === undefined) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future;
  if (next === undefined) return h;
  return { past: [...h.past, h.present], present: next, future: rest };
}

/** Apply a remote (non-undoable) change to every snapshot so undo never reverts someone else's edit. */
export function rebase<T>(h: History<T>, fn: (t: T) => T): History<T> {
  return { past: h.past.map(fn), present: fn(h.present), future: h.future.map(fn) };
}

export const canUndo = <T>(h: History<T>): boolean => h.past.length > 0;
export const canRedo = <T>(h: History<T>): boolean => h.future.length > 0;

export interface KeyLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

export function historyShortcut(e: KeyLike): "undo" | "redo" | null {
  if (!(e.metaKey || e.ctrlKey)) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  if (key === "y" && e.ctrlKey) return "redo";
  return null;
}

/** Cards whose frame or stack order changed between two snapshots (for PATCH /v1/cards/:id/frame). */
export function changedFrames(prev: Board, next: Board): Card[] {
  const before = new Map(prev.cards.map((c) => [c.id, c]));
  return next.cards.filter((c) => {
    const old = before.get(c.id);
    if (!old) return false;
    const a = old.frame;
    const b = c.frame;
    return a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h || old.order !== c.order;
  });
}
