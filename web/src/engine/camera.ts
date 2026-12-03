import type { Bounds, Point } from "../types";

/** screen = world * z + (x, y) */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Viewport {
  readonly w: number;
  readonly h: number;
}

/** Screen-space chrome insets (e.g. open left sidebar or right activity drawer) kept clear by `fitBounds`. */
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
  /** Pointer position in viewport-local screen pixels. */
  readonly x: number;
  readonly y: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const ZOOM_STEP = 1.25;
export const FIT_PADDING = 80;
const PINCH_SENSITIVITY = 0.0075;
const PINCH_DELTA_CAP = 40;
const LINE_HEIGHT_PX = 16;
const PAGE_HEIGHT_PX = 400;

export const IDENTITY: Camera = { x: 0, y: 0, z: 1 };

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export const worldToScreen = (cam: Camera, p: Point): Point => ({ x: p.x * cam.z + cam.x, y: p.y * cam.z + cam.y });

export const screenToWorld = (cam: Camera, p: Point): Point => ({ x: (p.x - cam.x) / cam.z, y: (p.y - cam.y) / cam.z });

export const panBy = (cam: Camera, dx: number, dy: number): Camera => ({ x: cam.x + dx, y: cam.y + dy, z: cam.z });

/** Zoom so the world point under `anchor` (screen px) stays under it. */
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

/** Trackpad two-finger scroll pans; pinch (ctrlKey) or cmd/ctrl+wheel zooms to cursor. */
export function applyWheel(cam: Camera, input: WheelInput): Camera {
  const scale = deltaScale(input.deltaMode);
  const dx = input.deltaX * scale;
  const dy = input.deltaY * scale;
  if (input.ctrlKey || input.metaKey) {
    const capped = Math.max(-PINCH_DELTA_CAP, Math.min(PINCH_DELTA_CAP, dy));
    return zoomAt(cam, { x: input.x, y: input.y }, cam.z * Math.exp(-capped * PINCH_SENSITIVITY));
  }
  return panBy(cam, -dx, -dy);
}

export function unionBounds(list: readonly Bounds[]): Bounds | null {
  if (list.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of list) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Camera that centers `bounds` inside the unobstructed viewport (respecting chrome insets), never zooming past `maxZ`. */
export function fitBounds(bounds: Bounds, viewport: Viewport, padding = FIT_PADDING, maxZ = 1, insets?: ViewportInsets): Camera {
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

/** Critically damped spring curve (k=7): starts from rest, reaches speed quickly, lands with zero overshoot. */
const GLIDE_K = 7;
const GLIDE_NORM = 1 - (1 + GLIDE_K) * Math.exp(-GLIDE_K);

export function criticallyDampedGlide(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return (1 - (1 + GLIDE_K * clamped) * Math.exp(-GLIDE_K * clamped)) / GLIDE_NORM;
}

/** Natural frequency (rad/s) for critically damped keyboard card-switching glides (99% at ~302ms). */
export const GLIDE_OMEGA_KEY = 22;
/** Calmer natural frequency (rad/s) for agent focus, search jumps, and tidy-tree framing (99% at ~474ms). */
export const GLIDE_OMEGA_AUTO = 14;

/** Camera spring velocity in world center px/s (`vx`, `vy`) and log-zoom/s (`vz`). */
export interface GlideVelocity {
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
}

export const ZERO_GLIDE_VELOCITY: GlideVelocity = { vx: 0, vy: 0, vz: 0 };

/** Rounds camera screen translation onto the device pixel grid so text lands crisp at rest. */
export function snapCameraToDpr(cam: Camera, dpr = 1): Camera {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return { x: Math.round(cam.x * scale) / scale, y: Math.round(cam.y * scale) / scale, z: cam.z };
}

/** Exact analytical critically damped spring step (ζ = 1); unconditionally stable at any positive `dt`. */
function stepCriticalAxis(pos: number, vel: number, goal: number, omega: number, dt: number, exp: number): readonly [number, number] {
  const disp = pos - goal;
  const n = (vel + omega * disp) * dt;
  return [goal + (disp + n) * exp, (vel - omega * n) * exp];
}

/**
 * One frame-rate-independent critically damped spring step in world-center + log-zoom space.
 * Preserving velocity across mid-flight retargets eliminates frame-1 launch spikes and keeps rapid
 * WASD / Arrow card switching continuous and overshoot-free.
 */
export function stepSpringCamera(
  current: Camera,
  velocity: GlideVelocity,
  target: Camera,
  viewport: Viewport,
  dtSec: number,
  omega = GLIDE_OMEGA_KEY,
): { readonly camera: Camera; readonly velocity: GlideVelocity; readonly settled: boolean } {
  const dt = Math.max(0, Math.min(1 / 30, dtSec));
  const exp = Math.exp(-omega * dt);
  const mid = { x: viewport.w / 2, y: viewport.h / 2 };
  const c0 = screenToWorld(current, mid);
  const c1 = screenToWorld(target, mid);
  const lnZ0 = Math.log(Math.max(MIN_ZOOM, current.z));
  const lnZ1 = Math.log(Math.max(MIN_ZOOM, target.z));

  const [cx, vx] = stepCriticalAxis(c0.x, velocity.vx, c1.x, omega, dt, exp);
  const [cy, vy] = stepCriticalAxis(c0.y, velocity.vy, c1.y, omega, dt, exp);
  const [lnZ, vz] = stepCriticalAxis(lnZ0, velocity.vz, lnZ1, omega, dt, exp);

  const z = clampZoom(Math.exp(lnZ));
  const errPx = Math.hypot(c1.x - cx, c1.y - cy) * z;
  const speedPx = Math.hypot(vx, vy) * z;
  const settled = errPx < 0.5 && speedPx < 30 && Math.abs(lnZ1 - lnZ) < 0.0005 && Math.abs(vz) < 0.01;
  if (settled) return { camera: target, velocity: ZERO_GLIDE_VELOCITY, settled: true };
  return {
    camera: { x: mid.x - cx * z, y: mid.y - cy * z, z },
    velocity: { vx, vy, vz },
    settled: false,
  };
}

export function visibleWorld(cam: Camera, viewport: Viewport): Bounds {
  const tl = screenToWorld(cam, { x: 0, y: 0 });
  return { x: tl.x, y: tl.y, w: viewport.w / cam.z, h: viewport.h / cam.z };
}

export const cameraTransform = (cam: Camera): string => `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.z})`;

export const zoomLabel = (cam: Camera): string => `${Math.round(cam.z * 100)}%`;

/** `desk.camera` for board `main` (as before boards existed), `desk.camera.<boardId>` for every other board. */
export const cameraKey = (board: string): string => (board === "main" ? "desk.camera" : `desk.camera.${board}`);

/** A saved `{ x, y, zoom }` camera, or null unless every value is finite and the zoom is within bounds. */
export function parseSavedCamera(raw: string | null): Camera | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null) return null;
    const { x, y, zoom } = v as Record<string, unknown>;
    const ok = [x, y, zoom].every((n) => typeof n === "number" && Number.isFinite(n));
    return ok && (zoom as number) >= MIN_ZOOM && (zoom as number) <= MAX_ZOOM ? { x: x as number, y: y as number, z: zoom as number } : null;
  } catch {
    return null;
  }
}

/** Browser-local camera from the last visit; storage may be blocked (private mode), which reads as none. */
export function loadSavedCamera(board: string): Camera | null {
  try {
    return parseSavedCamera(localStorage.getItem(cameraKey(board)));
  } catch {
    return null;
  }
}

export function saveCamera(cam: Camera, board: string): void {
  try {
    localStorage.setItem(cameraKey(board), JSON.stringify({ x: cam.x, y: cam.y, zoom: cam.z }));
  } catch {
    /* private mode: the camera just won't persist */
  }
}

/** How long a wheel gesture stays locked to its starting surface (canvas vs one card) to absorb trackpad inertia. */
export const WHEEL_LOCK_MS = 350;

export type WheelTarget = "canvas" | string;

export interface WheelLockState {
  readonly target: WheelTarget | null;
  readonly at: number;
}

export interface WheelHitInfo {
  /** Card id under the pointer, or `null` when over empty canvas. */
  readonly cardId: string | null;
  /** True when the card under the pointer is selected or engaged (focused). */
  readonly focused: boolean;
  /** True when the card under the pointer has vertical scroll overflow. */
  readonly scrollable: boolean;
  /** True when the wheel tick is predominantly vertical. */
  readonly vertical: boolean;
}

/**
 * Decides whether a non-zoom wheel tick belongs to a card or to canvas panning:
 * - A focused (`selected` or `engaged`) card under the pointer ALWAYS owns the wheel, so scrolling on that card
 *   never moves or wobbles the canvas screen (even at top/bottom or with slight diagonal trackpad drift).
 * - An active wheel gesture stays locked to whichever surface it started on (`canvas` or one overflowing card) for
 *   `WHEEL_LOCK_MS` after each tick, so trackpad inertia never leaks into canvas pan and floor pans never snag on cards.
 */
export function resolveWheelTarget(
  lock: WheelLockState,
  now: number,
  info: WheelHitInfo,
): { readonly target: WheelTarget; readonly next: WheelLockState } {
  if (info.cardId !== null && info.focused) {
    return { target: info.cardId, next: { target: info.cardId, at: now } };
  }
  const active = lock.target !== null && now - lock.at <= WHEEL_LOCK_MS ? lock.target : null;
  if (active === "canvas") return { target: "canvas", next: { target: "canvas", at: now } };
  if (active !== null && active === info.cardId) return { target: active, next: { target: active, at: now } };
  const target: WheelTarget = info.cardId !== null && info.scrollable && info.vertical ? info.cardId : "canvas";
  return { target, next: { target, at: now } };
}
