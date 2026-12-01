import type { Bounds, Point } from "../types";
import { screenToWorld, type Camera, type Viewport } from "./camera";

export const MINIMAP_SIZE: Viewport = { w: 164, h: 104 };
const MINIMAP_PAD = 8;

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

/** Fits `world` (content ∪ viewport) into the minimap with padding, centered on both axes. */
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

/** Camera (same zoom) that centers the world point under minimap point `p`. */
export function minimapPointToCamera(t: MinimapTransform, p: Point, cam: Camera, viewport: Viewport): Camera {
  const world = minimapToWorld(t, p);
  return { x: viewport.w / 2 - world.x * cam.z, y: viewport.h / 2 - world.y * cam.z, z: cam.z };
}
