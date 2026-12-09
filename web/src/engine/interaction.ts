import type { Board, Bounds, CanvasFrame, Card, FillStyle, Frame, InkShape, Point } from "../types";
import { boundsCenter, hitTestInkSegment, intersects, isClosedShape, rotatePoint, segmentToSegmentDistance, shapeBounds, translateShape } from "./rigging";

export const SNAP_THRESHOLD_PX = 6;
export const MIN_CARD_SIZE = 48;
export const HISTORY_LIMIT = 200;

export type Corner = "nw" | "ne" | "sw" | "se";

// ── geometry ────────────────────────────────────────────────────────────────

export function normalizeRect(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function containsPoint(b: Bounds, p: Point): boolean {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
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

const byOrder = (a: Card, b: Card): number => a.order - b.order;

/** Raise the cards above everything else, keeping their relative order (no-op when already on top). */
export function bringToFront(board: Board, ids: ReadonlySet<string>): Board {
  const chosen = board.cards.filter((c) => ids.has(c.id)).sort(byOrder);
  const top = board.cards.reduce<number | null>((max, c) => (!ids.has(c.id) && (max === null || c.order > max) ? c.order : max), null);
  if (chosen.length === 0 || top === null || chosen.every((c) => c.order > top)) return board;
  const raised = new Map(chosen.map((c, i) => [c.id, top + 1 + i]));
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

/** Diamond vertices (top, right, bottom, left) inscribed in the bounds. */
export function diamondPoints(b: Bounds): [Point, Point, Point, Point] {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return [
    { x: cx, y: b.y },
    { x: b.x + b.w, y: cy },
    { x: cx, y: b.y + b.h },
    { x: b.x, y: cy },
  ];
}

type RoughShape = Extract<InkShape, { x1: number }>;

export const fillStyleOf = (shape: RoughShape): FillStyle => shape.fillStyle ?? "none";

/** Point inside the closed outline (rect, diamond via L1, ellipse via L2), in the shape's own unrotated frame. */
export function insideClosedShape(shape: InkShape, p: Point): boolean {
  if (!isClosedShape(shape)) return false;
  const b = shapeBounds(shape);
  const c = boundsCenter(b);
  const local = shape.rotation ? rotatePoint(p, c, -shape.rotation) : p;
  const nx = Math.abs(local.x - c.x) / Math.max(1e-6, b.w / 2);
  const ny = Math.abs(local.y - c.y) / Math.max(1e-6, b.h / 2);
  if (shape.kind === "diamond") return nx + ny <= 1;
  if (shape.kind === "ellipse") return Math.hypot(nx, ny) <= 1;
  return nx <= 1 && ny <= 1;
}

/** Point hit on the drawn shape (rotation, curves and elbows included); text only counts inside its box. */
export const hitTestShape = (shape: InkShape, p: Point, radius: number): boolean => hitTestInkSegment(shape, p, p, shape.kind === "text" ? 0 : radius);

/** World-space title band above a frame's top edge: one 11px mono line, a 6px gap, ~7px per character. */
export const FRAME_LABEL_H = 17;
const FRAME_LABEL_CHAR_W = 7;

const within = (v: number, lo: number, hi: number): boolean => v >= lo && v <= hi;

function onFrameEdge(f: CanvasFrame, p: Point, tolerance: number): boolean {
  const nearX = within(p.x, f.x - tolerance, f.x + f.w + tolerance);
  const nearY = within(p.y, f.y - tolerance, f.y + f.h + tolerance);
  const onSide = nearY && (Math.abs(p.x - f.x) <= tolerance || Math.abs(p.x - f.x - f.w) <= tolerance);
  const onTopOrBottom = nearX && (Math.abs(p.y - f.y) <= tolerance || Math.abs(p.y - f.y - f.h) <= tolerance);
  const onLabel = within(p.x, f.x, f.x + Math.min(f.w, f.name.length * FRAME_LABEL_CHAR_W)) && within(p.y, f.y - FRAME_LABEL_H, f.y);
  return onSide || onTopOrBottom || onLabel;
}

/** The topmost frame whose outline passes within `tolerance` of `p` or whose title is under it; a press deeper inside misses. */
export function frameEdgeAt(frames: readonly CanvasFrame[], p: Point, tolerance: number): string | null {
  return frames.findLast((f) => onFrameEdge(f, p, tolerance))?.id ?? null;
}

/** The topmost frame whose outline the pointer path `from` → `to` crosses, or whose title is under `to`. */
function frameEdgeAlong(frames: readonly CanvasFrame[], from: Point, to: Point, tolerance: number): string | null {
  if (from.x === to.x && from.y === to.y) return frameEdgeAt(frames, to, tolerance);
  return (
    frames.findLast((f) => {
      const xs = [f.x, f.x + f.w, f.x + f.w, f.x];
      const ys = [f.y, f.y, f.y + f.h, f.y + f.h];
      for (let i = 0, j = 3; i < 4; j = i++) if (segmentToSegmentDistance(from, to, xs[j]!, ys[j]!, xs[i]!, ys[i]!) <= tolerance) return true;
      return onFrameEdge(f, to, tolerance);
    })?.id ?? null
  );
}

/**
 * Where an eraser or bucket press tests ink. `from` is the previous pointer sample, so a fast swipe erases everything
 * the segment between samples crosses. `visual` is the ink as drawn (card-anchored shapes resolved to their scrolled
 * spot, hidden ones left out); hits are matched back to `board.ink` by id.
 */
export interface InkProbe {
  readonly from?: Point;
  readonly visual?: readonly InkShape[];
}

/** Erases every ink shape the pointer path touches, and the topmost frame whose outline or title it touches. */
export function eraseAt(board: Board, p: Point, radius: number, probe: InkProbe = {}): Board {
  const from = probe.from ?? p;
  const hit = new Set<string>();
  for (const s of probe.visual ?? board.ink) if (hitTestInkSegment(s, from, p, s.kind === "text" ? 0 : radius)) hit.add(s.id);
  const ink = hit.size === 0 ? board.ink : board.ink.filter((s) => !hit.has(s.id));
  const frame = frameEdgeAlong(board.frames, from, p, radius);
  if (ink.length === board.ink.length && frame === null) return board;
  return { ...board, ink, frames: frame === null ? board.frames : board.frames.filter((f) => f.id !== frame) };
}

// ── bucket fill ─────────────────────────────────────────────────────────────

export const FILL_CYCLE: readonly FillStyle[] = ["none", "hachure", "cross-hatch", "solid"];

export const nextFillStyle = (s: FillStyle): FillStyle => FILL_CYCLE[(FILL_CYCLE.indexOf(s) + 1) % FILL_CYCLE.length] ?? "none";

/** Bucket fill: cycle none → hachure → cross-hatch → solid on the topmost closed shape under the point, as drawn. */
export function bucketFill(board: Board, p: Point, visual: readonly InkShape[] = board.ink): Board {
  const target = visual.findLast((s) => isClosedShape(s) && insideClosedShape(s, p));
  const i = target ? board.ink.findIndex((s) => s.id === target.id) : -1;
  const shape = board.ink[i];
  if (!shape || !isClosedShape(shape)) return board;
  const filled: InkShape = { ...shape, fillStyle: nextFillStyle(fillStyleOf(shape)) };
  return { ...board, ink: board.ink.map((s, j) => (j === i ? filled : s)) };
}

// ── lasso ───────────────────────────────────────────────────────────────────

/** Even-odd ray casting. */
export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (!a || !b) continue;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const centerOf = (b: Bounds): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export interface LassoHit {
  readonly cards: string[];
  readonly ink: string[];
}

/** Cards and ink whose center falls inside the freehand lasso polygon. */
export function lassoSelect(board: Board, poly: readonly Point[]): LassoHit {
  if (poly.length < 3) return { cards: [], ink: [] };
  return {
    cards: board.cards.filter((c) => pointInPolygon(centerOf(c.frame), poly)).map((c) => c.id),
    ink: board.ink.filter((s) => pointInPolygon(centerOf(shapeBounds(s)), poly)).map((s) => s.id),
  };
}

export function deleteInk(board: Board, ids: ReadonlySet<string>): Board {
  const ink = board.ink.filter((s) => !ids.has(s.id));
  return ink.length === board.ink.length ? board : { ...board, ink };
}

// ── canvas frames ───────────────────────────────────────────────────────────

export const MIN_FRAME_SIZE = 24;

export function nextFrameName(frames: readonly CanvasFrame[]): string {
  const n = frames.reduce((max, f) => Math.max(max, Number(/^Frame (\d+)$/.exec(f.name)?.[1] ?? 0)), 0);
  return `Frame ${n + 1}`;
}

export function addFrame(board: Board, id: string, rect: Bounds): Board {
  return { ...board, frames: [...board.frames, { id, name: nextFrameName(board.frames), ...rect }] };
}

export function renameFrame(board: Board, id: string, name: string): Board {
  const trimmed = name.trim();
  const frame = board.frames.find((f) => f.id === id);
  if (!frame || !trimmed || trimmed === frame.name) return board;
  return { ...board, frames: board.frames.map((f) => (f.id === id ? { ...f, name: trimmed } : f)) };
}

export function deleteFrame(board: Board, id: string): Board {
  const frames = board.frames.filter((f) => f.id !== id);
  return frames.length === board.frames.length ? board : { ...board, frames };
}

/** Cards and ink grouped by a frame: their centers sit inside it. */
export function frameContents(board: Board, frame: Bounds): LassoHit {
  return {
    cards: board.cards.filter((c) => containsPoint(frame, centerOf(c.frame))).map((c) => c.id),
    ink: board.ink.filter((s) => containsPoint(frame, centerOf(shapeBounds(s)))).map((s) => s.id),
  };
}

/** Move a frame together with every card and ink shape it groups. */
export function moveFrame(board: Board, id: string, dx: number, dy: number): Board {
  const frame = board.frames.find((f) => f.id === id);
  if (!frame || (dx === 0 && dy === 0)) return board;
  const inside = frameContents(board, frame);
  const inkIds = new Set(inside.ink);
  const moved = moveCards(board, new Set(inside.cards), dx, dy);
  return {
    ...moved,
    frames: board.frames.map((f) => (f.id === id ? { ...f, x: f.x + dx, y: f.y + dy } : f)),
    ink: board.ink.map((s) => (inkIds.has(s.id) ? translateShape(s, dx, dy) : s)),
  };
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
  let changed = false;
  const present = fn(h.present);
  if (present !== h.present) changed = true;
  let pastChanged = false;
  const past = h.past.map((item) => {
    const next = fn(item);
    if (next !== item) pastChanged = true;
    return next;
  });
  let futureChanged = false;
  const future = h.future.map((item) => {
    const next = fn(item);
    if (next !== item) futureChanged = true;
    return next;
  });
  if (!changed && !pastChanged && !futureChanged) return h;
  return { past: pastChanged ? past : h.past, present, future: futureChanged ? future : h.future };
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

/** ⌘/Ctrl `+` `=` (or numpad Add) zooms in, `-` `_` (numpad Subtract) out, `0` resets to 100%; plain keys never match. */
export function zoomShortcut(e: Omit<KeyLike, "shiftKey"> & { readonly code: string }): 1 | -1 | 0 | null {
  if (!(e.metaKey || e.ctrlKey)) return null;
  if (e.key === "+" || e.key === "=" || e.code === "Equal" || e.code === "NumpadAdd") return 1;
  if (e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract") return -1;
  if (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0") return 0;
  return null;
}

/**
 * Cards whose frame geometry or stack rank changed between two snapshots, each with its dense integer `zIndex`
 * (0 = bottom) for `PATCH /v1/cards/:id/frame`. Raising one card shifts the ranks of the cards it passes, so
 * those are reported too (`geomChanged: false`) and the client sends only `{ zIndex }` without clobbering
 * concurrent remote moves.
 */
export function changedFrames(prev: Board, next: Board): Array<{ readonly card: Card; readonly zIndex: number; readonly geomChanged: boolean }> {
  const before = new Map(prev.cards.map((c) => [c.id, c]));
  const prevRanks = stackRanks(prev.cards);
  const nextRanks = stackRanks(next.cards);
  return next.cards.flatMap((c) => {
    const old = before.get(c.id);
    const rank = nextRanks.get(c.id) ?? 1;
    if (!old) return [];
    const a = old.frame;
    const b = c.frame;
    const geomChanged = a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h || a.heightMode !== b.heightMode;
    return geomChanged || old.order !== c.order || prevRanks.get(c.id) !== rank ? [{ card: c, zIndex: rank - 1, geomChanged }] : [];
  });
}
