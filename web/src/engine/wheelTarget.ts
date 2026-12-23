export const WHEEL_LOCK_MS = 350;

// why: a string such as "canvas" is a valid Card id, so the Board needs a value no Card can have.
export const BOARD_WHEEL = Symbol("board");

export type WheelTarget = typeof BOARD_WHEEL | string;

export interface WheelLockState {
  readonly target: WheelTarget | null;
  readonly at: number;
}

export interface WheelHitInfo {
  readonly cardId: string | null;
  readonly scrollable: boolean;
  readonly vertical: boolean;
}

export const heldWheelTarget = (lock: WheelLockState, now: number): WheelTarget | null =>
  lock.target !== null && now - lock.at <= WHEEL_LOCK_MS ? lock.target : null;

export function resolveWheelTarget(
  lock: WheelLockState,
  now: number,
  info: WheelHitInfo,
): { readonly target: WheelTarget; readonly next: WheelLockState } {
  const held = heldWheelTarget(lock, now);
  const takesCard = held === info.cardId || (held !== BOARD_WHEEL && info.scrollable && info.vertical);
  const target: WheelTarget = info.cardId !== null && takesCard ? info.cardId : BOARD_WHEEL;
  return { target, next: { target, at: now } };
}

export function hasScrollRoom(top: number, max: number, dy: number): boolean {
  if (dy > 0) return top < max - 0.5;
  if (dy < 0) return top > 0.5;
  return false;
}
