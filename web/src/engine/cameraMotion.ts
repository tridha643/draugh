import type { Point } from "../../../src/domain/geo";
import { type Camera, type Viewport, MIN_ZOOM, MAX_ZOOM, clampZoom, screenToWorld, panBy, placeAt } from "./camera";

const GLIDE_K = 7;
const GLIDE_NORM = 1 - (1 + GLIDE_K) * Math.exp(-GLIDE_K);

export function criticallyDampedGlide(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return (1 - (1 + GLIDE_K * clamped) * Math.exp(-GLIDE_K * clamped)) / GLIDE_NORM;
}

export const GLIDE_OMEGA_KEY = 22;
export const GLIDE_OMEGA_AUTO = 14;

export interface GlideVelocity {
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
}

export const ZERO_GLIDE_VELOCITY: GlideVelocity = { vx: 0, vy: 0, vz: 0 };

function stepCriticalAxis(pos: number, vel: number, goal: number, omega: number, dt: number, exp: number): readonly [number, number] {
  const disp = pos - goal;
  const n = (vel + omega * disp) * dt;
  return [goal + (disp + n) * exp, (vel - omega * n) * exp];
}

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

export const ZOOM_SPRING_OMEGA = (2 * Math.PI) / 0.18;
export const PAN_SPEED_KEPT_PER_MS = 0.994;
export const MIN_FLING_PX_PER_S = 60;
const LN_MIN_ZOOM = Math.log(MIN_ZOOM);
const LN_MAX_ZOOM = Math.log(MAX_ZOOM);

export interface ZoomSpring {
  readonly lnZ: number;
  readonly velocity: number;
  readonly goal: number;
  readonly anchor: Point;
  readonly world: Point;
}

export function retargetZoomSpring(live: Camera, prev: ZoomSpring | null, anchor: Point, factor: number): ZoomSpring {
  const base = prev?.goal ?? Math.log(live.z);
  return {
    lnZ: Math.log(live.z),
    velocity: prev?.velocity ?? 0,
    goal: Math.min(LN_MAX_ZOOM, Math.max(LN_MIN_ZOOM, base + Math.log(factor))),
    anchor,
    world: screenToWorld(live, anchor),
  };
}

export function stepZoomSpring(spring: ZoomSpring, dtSec: number, omega = ZOOM_SPRING_OMEGA): { readonly camera: Camera; readonly spring: ZoomSpring; readonly settled: boolean } {
  const dt = Math.max(0, Math.min(1 / 30, dtSec));
  const [lnZ, velocity] = stepCriticalAxis(spring.lnZ, spring.velocity, spring.goal, omega, dt, Math.exp(-omega * dt));
  const settled = Math.abs(spring.goal - lnZ) < 0.0005 && Math.abs(velocity) < 0.01;
  const z = Math.exp(settled ? spring.goal : lnZ);
  return { camera: placeAt(spring.anchor, spring.world, z), spring: { ...spring, lnZ, velocity: settled ? 0 : velocity }, settled };
}

export interface PanVelocity {
  readonly x: number;
  readonly y: number;
}

export function stepPanInertia(cam: Camera, velocity: PanVelocity, dtMs: number, rate = PAN_SPEED_KEPT_PER_MS): { readonly camera: Camera; readonly velocity: PanVelocity; readonly settled: boolean } {
  const dt = Math.max(0, Math.min(64, dtMs));
  const decay = rate ** dt;
  const travel = (decay - 1) / Math.log(rate) / 1000;
  const next = { x: velocity.x * decay, y: velocity.y * decay };
  const settled = Math.hypot(next.x, next.y) < MIN_FLING_PX_PER_S / 4;
  return { camera: panBy(cam, velocity.x * travel, velocity.y * travel), velocity: settled ? { x: 0, y: 0 } : next, settled };
}
