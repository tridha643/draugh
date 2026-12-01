import type { Bounds, Point } from "../types";
import { screenToWorld, type Camera, type Viewport } from "./camera";

export const MINIMAP_SIZE: Viewport = { w: 164, h: 104 };
const MINIMAP_PAD = 8;
/** Board content is padded by this share of its larger side (at least `MIN_CONTENT_PAD` world units) before it is fit. */
const CONTENT_PAD_RATIO = 0.22;
const MIN_CONTENT_PAD = 240;
const NO_GRAB: Point = { x: 0, y: 0 };

/** minimap = (world - origin) * scale + offset */
export interface MinimapTransform {
  readonly scale: number;
  readonly originX: number;
  readonly originY: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

/** World rect the camera currently shows. */
export function viewportWorldRect(cam: Camera, viewport: Viewport): Bounds {
  const tl = screenToWorld(cam, { x: 0, y: 0 });
  return { x: tl.x, y: tl.y, w: viewport.w / cam.z, h: viewport.h / cam.z };
}

/**
 * The world rect the minimap shows: the board's content bounds with generous padding, so panning or dragging never
 * rescales it. Only an empty board falls back to the camera's own view.
 */
export function minimapWorld(content: Bounds | null, view: Bounds): Bounds {
  if (!content) return view;
  const pad = Math.max(MIN_CONTENT_PAD, Math.max(content.w, content.h) * CONTENT_PAD_RATIO);
  return { x: content.x - pad, y: content.y - pad, w: content.w + pad * 2, h: content.h + pad * 2 };
}

/** Fits `world` into the minimap with padding, centered on both axes. */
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

/**
 * Where inside the viewport rect a press landed, as a minimap-px offset from its center: a press inside the rect grabs it
 * there and drags it 1:1; a press outside returns zero, so the view centers on the pressed point.
 */
export function minimapGrabOffset(t: MinimapTransform, p: Point, cam: Camera, viewport: Viewport): Point {
  const r = boundsToMinimap(t, viewportWorldRect(cam, viewport));
  const inside = p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  return inside ? { x: p.x - (r.x + r.w / 2), y: p.y - (r.y + r.h / 2) } : NO_GRAB;
}

const VIEW_INSET = 0.5;
const MIN_VIEW = 2;

/** The viewport rect clipped inside the minimap (a hairline inset, at least 2px), so its edge always reads; off-map views pin to the nearest side. */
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

/** Camera (same zoom) that centers the world point under minimap point `p` minus the grab offset. */
export function minimapPointToCamera(t: MinimapTransform, p: Point, cam: Camera, viewport: Viewport, grab: Point = NO_GRAB): Camera {
  const world = minimapToWorld(t, { x: p.x - grab.x, y: p.y - grab.y });
  return { x: viewport.w / 2 - world.x * cam.z, y: viewport.h / 2 - world.y * cam.z, z: cam.z };
}
