export const WHEEL_LOCK_MS = 350;

export type WheelTarget = "canvas" | string;

export interface WheelLockState {
  readonly target: WheelTarget | null;
  readonly at: number;
}

export interface WheelHitInfo {
  readonly cardId: string | null;
  readonly scrollable: boolean;
  readonly vertical: boolean;
}

export function resolveWheelTarget(
  lock: WheelLockState,
  now: number,
  info: WheelHitInfo,
): { readonly target: WheelTarget; readonly next: WheelLockState } {
  const active = lock.target !== null && now - lock.at <= WHEEL_LOCK_MS ? lock.target : null;
  if (active === "canvas") return { target: "canvas", next: { target: "canvas", at: now } };
  if (active !== null && active === info.cardId) return { target: active, next: { target: active, at: now } };
  const target: WheelTarget = info.cardId !== null && info.scrollable && info.vertical ? info.cardId : "canvas";
  return { target, next: { target, at: now } };
}

export function hasScrollRoom(top: number, max: number, dy: number): boolean {
  if (dy > 0) return top < max - 0.5;
  if (dy < 0) return top > 0.5;
  return false;
}
