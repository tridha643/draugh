import type { Frame, MarkNoteData, Point } from "../types";

export type Side = "left" | "right" | "top" | "bottom";

const NORMALS: Record<Side, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

const MIN_HANDLE = 24;
const MAX_HANDLE = 160;
const HANDLE_RATIO = 0.4;

export const center = (f: Frame): Point => ({ x: f.x + f.w / 2, y: f.y + f.h / 2 });

/** Point where the ray from the frame's center toward `toward` leaves the frame. */
export function anchorOnBoundary(frame: Frame, toward: Point): Point {
  const c = center(frame);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const tx = dx === 0 ? Infinity : frame.w / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : frame.h / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

export function sideAnchor(frame: Frame, side: Side): Point {
  const c = center(frame);
  switch (side) {
    case "left":
      return { x: frame.x, y: c.y };
    case "right":
      return { x: frame.x + frame.w, y: c.y };
    case "top":
      return { x: c.x, y: frame.y };
    case "bottom":
      return { x: c.x, y: frame.y + frame.h };
  }
}

/** The pair of sides two frames face each other on; horizontal wins unless the gap is clearly vertical. */
export function facingSides(from: Frame, to: Frame): readonly [Side, Side] {
  const a = center(from);
  const b = center(to);
  const gapX = Math.abs(b.x - a.x) - (from.w + to.w) / 2;
  const gapY = Math.abs(b.y - a.y) - (from.h + to.h) / 2;
  if (gapY > gapX) return b.y >= a.y ? ["bottom", "top"] : ["top", "bottom"];
  return b.x >= a.x ? ["right", "left"] : ["left", "right"];
}

export interface Connector {
  readonly d: string;
  readonly start: Point;
  readonly end: Point;
  readonly c1: Point;
  readonly c2: Point;
}

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

/** Smooth single-stroke cubic bezier from one card boundary to another, leaving each side along its normal. */
export function lineagePath(from: Frame, to: Frame): Connector {
  const [sa, sb] = facingSides(from, to);
  const start = sideAnchor(from, sa);
  const end = sideAnchor(to, sb);
  const k = Math.min(MAX_HANDLE, Math.max(MIN_HANDLE, Math.hypot(end.x - start.x, end.y - start.y) * HANDLE_RATIO));
  const c1 = { x: start.x + NORMALS[sa].x * k, y: start.y + NORMALS[sa].y * k };
  const c2 = { x: end.x + NORMALS[sb].x * k, y: end.y + NORMALS[sb].y * k };
  const d = `M ${fmt(start.x)} ${fmt(start.y)} C ${fmt(c1.x)} ${fmt(c1.y)}, ${fmt(c2.x)} ${fmt(c2.y)}, ${fmt(end.x)} ${fmt(end.y)}`;
  return { d, start, end, c1, c2 };
}

/** Open chevron arrowhead at `tip`, aligned with the tangent coming from `from`. */
export function arrowHead(tip: Point, from: Point, size = 8): string {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 7;
  const a = { x: tip.x - size * Math.cos(angle - spread), y: tip.y - size * Math.sin(angle - spread) };
  const b = { x: tip.x - size * Math.cos(angle + spread), y: tip.y - size * Math.sin(angle + spread) };
  return `M ${fmt(a.x)} ${fmt(a.y)} L ${fmt(tip.x)} ${fmt(tip.y)} L ${fmt(b.x)} ${fmt(b.y)}`;
}

/** World position of a margin note attached to a card; it travels with the card. */
export function noteAnchor(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): Point {
  return { x: frame.x + frame.w + note.dx, y: frame.y + note.dy };
}

/** Offset that pins a note dropped at world point `p` to the card's top-right corner. */
export function noteOffset(frame: Frame, p: Point): { dx: number; dy: number } {
  return { dx: p.x - (frame.x + frame.w), dy: p.y - frame.y };
}

/** Leader from the card edge nearest the note to the note's left edge. */
export function noteLeader(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): { from: Point; to: Point } {
  const to = noteAnchor(frame, note);
  const y = Math.min(frame.y + frame.h, Math.max(frame.y, to.y));
  const from = to.x >= frame.x + frame.w ? { x: frame.x + frame.w, y } : anchorOnBoundary(frame, to);
  return { from, to };
}

const EDGE_SAMPLES = 24;

/** Distance from `p` to a lineage connector's cubic, sampled as a polyline. */
export function connectorDistance(c: Connector, p: Point): number {
  let best = Infinity;
  let prev = c.start;
  for (let i = 1; i <= EDGE_SAMPLES; i++) {
    const t = i / EDGE_SAMPLES;
    const u = 1 - t;
    const q = {
      x: u * u * u * c.start.x + 3 * u * u * t * c.c1.x + 3 * u * t * t * c.c2.x + t * t * t * c.end.x,
      y: u * u * u * c.start.y + 3 * u * u * t * c.c1.y + 3 * u * t * t * c.c2.y + t * t * t * c.end.y,
    };
    const vx = q.x - prev.x;
    const vy = q.y - prev.y;
    const len2 = vx * vx + vy * vy;
    const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - prev.x) * vx + (p.y - prev.y) * vy) / len2));
    best = Math.min(best, Math.hypot(p.x - (prev.x + k * vx), p.y - (prev.y + k * vy)));
    prev = q;
  }
  return best;
}

/** Id of the lineage edge whose connector passes within `tolerance` of `p`, nearest first. */
export function edgeAt(frames: ReadonlyMap<string, Frame>, edges: readonly { readonly id: string; readonly from: string; readonly to: string }[], p: Point, tolerance: number): string | null {
  let hit: string | null = null;
  let bestD = tolerance;
  for (const e of edges) {
    const a = frames.get(e.from);
    const b = frames.get(e.to);
    if (!a || !b) continue;
    const d = connectorDistance(lineagePath(a, b), p);
    if (d <= bestD) [hit, bestD] = [e.id, d];
  }
  return hit;
}
