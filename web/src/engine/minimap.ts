import { lineVertices } from "./rigging";
import { isLineShape } from "./riggingGeometry";
import type { InkShape } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { screenToWorld, type Camera, type Viewport } from "./camera";

export const MINIMAP_SIZE: Viewport = { w: 164, h: 104 };
const MINIMAP_PAD = 8;
const CONTENT_PAD_RATIO = 0.22;
const MIN_CONTENT_PAD = 240;
const NO_GRAB: Point = { x: 0, y: 0 };

export interface MinimapTransform {
  readonly scale: number;
  readonly originX: number;
  readonly originY: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

export function viewportWorldRect(cam: Camera, viewport: Viewport): Bounds {
  const tl = screenToWorld(cam, { x: 0, y: 0 });
  return { x: tl.x, y: tl.y, w: viewport.w / cam.z, h: viewport.h / cam.z };
}

export function minimapWorld(content: Bounds | null, view: Bounds): Bounds {
  if (!content) return view;
  const pad = Math.max(MIN_CONTENT_PAD, Math.max(content.w, content.h) * CONTENT_PAD_RATIO);
  return { x: content.x - pad, y: content.y - pad, w: content.w + pad * 2, h: content.h + pad * 2 };
}

export function minimapTransform(world: Bounds, size: Viewport = MINIMAP_SIZE, pad = MINIMAP_PAD): MinimapTransform {
  const w = Math.max(world.w, 1);
  const h = Math.max(world.h, 1);
  const scale = Math.min((size.w - pad * 2) / w, (size.h - pad * 2) / h);
  return {
    scale,
    originX: world.x,
    originY: world.y,
    offsetX: (size.w - w * scale) / 2,
    offsetY: (size.h - h * scale) / 2,
  };
}

export const worldToMinimap = (t: MinimapTransform, p: Point): Point => ({
  x: (p.x - t.originX) * t.scale + t.offsetX,
  y: (p.y - t.originY) * t.scale + t.offsetY,
});

export const minimapToWorld = (t: MinimapTransform, p: Point): Point => ({
  x: (p.x - t.offsetX) / t.scale + t.originX,
  y: (p.y - t.offsetY) / t.scale + t.originY,
});

export function boundsToMinimap(t: MinimapTransform, b: Bounds): Bounds {
  const p = worldToMinimap(t, b);
  return { x: p.x, y: p.y, w: b.w * t.scale, h: b.h * t.scale };
}

const VIEW_INSET = 0.5;
const MIN_VIEW = 2;

export function clampViewRect(r: Bounds, size: Viewport = MINIMAP_SIZE): Bounds {
  const axis = (start: number, len: number, max: number): [number, number] => {
    const lo = Math.min(Math.max(start, VIEW_INSET), max - VIEW_INSET - MIN_VIEW);
    const hi = Math.max(Math.min(start + len, max - VIEW_INSET), lo + MIN_VIEW);
    return [lo, hi - lo];
  };
  const [x, w] = axis(r.x, r.w, size.w);
  const [y, h] = axis(r.y, r.h, size.h);
  return { x, y, w, h };
}

export function viewCenterOffset(t: MinimapTransform, p: Point, cam: Camera, viewport: Viewport): Point {
  const r = boundsToMinimap(t, viewportWorldRect(cam, viewport));
  return { x: p.x - (r.x + r.w / 2), y: p.y - (r.y + r.h / 2) };
}

export function minimapGrabOffset(t: MinimapTransform, p: Point, cam: Camera, viewport: Viewport): Point | null {
  const drawn = clampViewRect(boundsToMinimap(t, viewportWorldRect(cam, viewport)));
  const inside = p.x >= drawn.x && p.x <= drawn.x + drawn.w && p.y >= drawn.y && p.y <= drawn.y + drawn.h;
  return inside ? viewCenterOffset(t, p, cam, viewport) : null;
}

export const DRAG_SLOP_PX = 3;

export const exceedsSlop = (from: Point, to: Point, slop = DRAG_SLOP_PX): boolean => Math.hypot(to.x - from.x, to.y - from.y) > slop;

const STROKE_POINTS = 12;

export type MinimapInk =
  | { readonly kind: "segment"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
  | { readonly kind: "path"; readonly points: string }
  | { readonly kind: "ellipse"; readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }
  | { readonly kind: "box"; readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export function minimapInk(t: MinimapTransform, shape: InkShape, bounds: Bounds): MinimapInk {
  if (isLineShape(shape)) {
    const vertices = lineVertices(shape).map((p) => worldToMinimap(t, p));
    if (vertices.length > 2) {
      return { kind: "path", points: vertices.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ") };
    }
    const a = vertices[0]!;
    const b = vertices[1]!;
    return { kind: "segment", x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  }
  if (shape.kind === "stroke" && shape.points.length > 1) {
    const last = shape.points.length - 1;
    const count = Math.min(shape.points.length, STROKE_POINTS);
    const kept = Array.from({ length: count }, (_, i) => shape.points[Math.round((i * last) / (count - 1))]).filter((pt) => pt !== undefined);
    const points = kept.map(([x, y]) => worldToMinimap(t, { x, y })).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`);
    return { kind: "path", points: points.join(" ") };
  }
  const box = boundsToMinimap(t, bounds);
  if (shape.kind === "ellipse") return { kind: "ellipse", cx: box.x + box.w / 2, cy: box.y + box.h / 2, rx: box.w / 2, ry: box.h / 2 };
  return { kind: "box", ...box };
}

export function minimapPointToCamera(t: MinimapTransform, p: Point, cam: Camera, viewport: Viewport, grab: Point = NO_GRAB): Camera {
  const world = minimapToWorld(t, { x: p.x - grab.x, y: p.y - grab.y });
  return { x: viewport.w / 2 - world.x * cam.z, y: viewport.h / 2 - world.y * cam.z, z: cam.z };
}
