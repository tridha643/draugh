import type { Bounds, Point } from "../../../src/domain/geo";

export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Viewport {
  readonly w: number;
  readonly h: number;
}

export interface ViewportInsets {
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
}

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly x: number;
  readonly y: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const ZOOM_STEP = 1.25;
export const FIT_PADDING = 80;
const FIT_PADDING_RATIO = 0.08;
const PINCH_SENSITIVITY = 0.01;
const PINCH_DELTA_CAP = 30;
const LINE_HEIGHT_PX = 16;
const PAGE_HEIGHT_PX = 400;

export const IDENTITY: Camera = { x: 0, y: 0, z: 1 };

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export const screenToWorld = (cam: Camera, p: Point): Point => ({ x: (p.x - cam.x) / cam.z, y: (p.y - cam.y) / cam.z });

export const panBy = (cam: Camera, dx: number, dy: number): Camera => ({ x: cam.x + dx, y: cam.y + dy, z: cam.z });

export function zoomAt(cam: Camera, anchor: Point, nextZ: number): Camera {
  const z = clampZoom(nextZ);
  const w = screenToWorld(cam, anchor);
  return { x: anchor.x - w.x * z, y: anchor.y - w.y * z, z };
}

export function zoomStep(cam: Camera, viewport: Viewport, direction: 1 | -1): Camera {
  const factor = direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP;
  return zoomAt(cam, { x: viewport.w / 2, y: viewport.h / 2 }, cam.z * factor);
}

export const resetZoom = (cam: Camera, viewport: Viewport): Camera => zoomAt(cam, { x: viewport.w / 2, y: viewport.h / 2 }, 1);

function deltaScale(deltaMode: number): number {
  if (deltaMode === 1) return LINE_HEIGHT_PX;
  if (deltaMode === 2) return PAGE_HEIGHT_PX;
  return 1;
}

export function directZoomFactor({ deltaY, deltaMode }: Pick<WheelInput, "deltaMode" | "deltaY">): number {
  const capped = Math.max(-PINCH_DELTA_CAP, Math.min(PINCH_DELTA_CAP, deltaY * deltaScale(deltaMode)));
  return Math.exp(-capped * PINCH_SENSITIVITY);
}

export function applyWheel(cam: Camera, input: WheelInput): Camera {
  if (input.ctrlKey || input.metaKey) return zoomAt(cam, input, cam.z * directZoomFactor(input));
  const scale = deltaScale(input.deltaMode);
  return panBy(cam, -input.deltaX * scale, -input.deltaY * scale);
}

export function fitBounds(bounds: Bounds, viewport: Viewport, padding = Math.min(FIT_PADDING, viewport.w * FIT_PADDING_RATIO), maxZ = 1, insets?: ViewportInsets): Camera {
  const left = insets?.left ?? 0;
  const right = insets?.right ?? 0;
  const top = insets?.top ?? 0;
  const bottom = insets?.bottom ?? 0;
  const innerW = Math.max(1, viewport.w - left - right);
  const innerH = Math.max(1, viewport.h - top - bottom);
  const availW = Math.max(1, innerW - padding * 2);
  const availH = Math.max(1, innerH - padding * 2);
  const z = clampZoom(Math.min(availW / Math.max(1, bounds.w), availH / Math.max(1, bounds.h), maxZ));
  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  const centerX = left + innerW / 2;
  const centerY = top + innerH / 2;
  return { x: centerX - cx * z, y: centerY - cy * z, z };
}

const PHONE_MAX_W = 640;
const PHONE_MAX_H = 500;
export const PHONE_FIT_PADDING = 16;

export function phoneInsets(viewport: Viewport): ViewportInsets | null {
  if (viewport.w <= PHONE_MAX_W) return { top: 60, bottom: 84 };
  if (viewport.h <= PHONE_MAX_H) return { top: 52, bottom: 84 };
  return null;
}

const NOTE_WRITING_ZOOM = 1.2;

export function noteWritingCamera(box: Bounds, cam: Camera, viewport: Viewport, insets: ViewportInsets = {}): Camera {
  if (!phoneInsets(viewport)) {
    const left = 16 - box.x * cam.z;
    const right = viewport.w - (insets.right ?? 0) - 16 - (box.x + box.w) * cam.z;
    const top = (insets.top ?? 0) + 16 - box.y * cam.z;
    const bottom = viewport.h - 84 - (box.y + box.h) * cam.z;
    return { x: Math.max(left, Math.min(cam.x, right)), y: Math.max(top, Math.min(cam.y, bottom)), z: cam.z };
  }
  // why: a phone keyboard covers the bottom half of the screen.
  const z = Math.min(Math.max(cam.z, NOTE_WRITING_ZOOM), (viewport.w - 2 * PHONE_FIT_PADDING) / box.w);
  return { x: viewport.w / 2 - (box.x + box.w / 2) * z, y: viewport.h * 0.22 - box.y * z, z };
}

export function snapCameraToDpr(cam: Camera, dpr = 1): Camera {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return { x: Math.round(cam.x * scale) / scale, y: Math.round(cam.y * scale) / scale, z: cam.z };
}

export const cameraTransform = (cam: Camera): string => `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;

export const zoomLabel = (cam: Camera): string => `${Math.round(cam.z * 100)}%`;

const NOTCH_PX = 100;
const MAX_NOTCHES_PER_TICK = 2;

export function isDiscreteWheel(input: Pick<WheelInput, "deltaMode" | "deltaX" | "deltaY">): boolean {
  if (input.deltaMode !== 0) return true;
  return input.deltaX === 0 && Number.isInteger(input.deltaY) && Math.abs(input.deltaY) >= 50;
}

export function wheelZoomFactor(input: Pick<WheelInput, "deltaMode" | "deltaY">): number {
  const px = input.deltaMode === 1 ? (input.deltaY * NOTCH_PX) / 3 : input.deltaMode === 2 ? input.deltaY * NOTCH_PX : input.deltaY;
  const notches = Math.max(-MAX_NOTCHES_PER_TICK, Math.min(MAX_NOTCHES_PER_TICK, px / NOTCH_PX));
  return ZOOM_STEP ** -notches;
}

export const placeAt = (anchor: Point, world: Point, z: number): Camera => ({ x: anchor.x - world.x * z, y: anchor.y - world.y * z, z });

export function pinchCamera(start: Camera, from: readonly [Point, Point], to: readonly [Point, Point]): Camera {
  const spread0 = Math.max(1, Math.hypot(from[1].x - from[0].x, from[1].y - from[0].y));
  const spread1 = Math.max(1, Math.hypot(to[1].x - to[0].x, to[1].y - to[0].y));
  const mid0 = { x: (from[0].x + from[1].x) / 2, y: (from[0].y + from[1].y) / 2 };
  const mid1 = { x: (to[0].x + to[1].x) / 2, y: (to[0].y + to[1].y) / 2 };
  return placeAt(mid1, screenToWorld(start, mid0), clampZoom(start.z * (spread1 / spread0)));
}

export const gestureCamera = (start: Camera, anchor: Point, scale: number): Camera => zoomAt(start, anchor, start.z * (Number.isFinite(scale) && scale > 0 ? scale : 1));

export function frameToHostPoint(rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }, layout: Viewport, p: Point): Point {
  const sx = layout.w > 0 ? rect.width / layout.w : 1;
  const sy = layout.h > 0 ? rect.height / layout.h : 1;
  return { x: rect.left + p.x * sx, y: rect.top + p.y * sy };
}
