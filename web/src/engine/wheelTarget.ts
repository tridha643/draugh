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

const SWIPE_GAP_MS = 80;
const FADING_STEP_PX = 3;

// why: Safari hides the gesture phase. After a pause, compare against the fading tail so even a steady new swipe can take over.
export function createSwipeDetector(): (event: Pick<WheelEvent, "deltaX" | "deltaY" | "timeStamp">) => boolean {
  let at = -Infinity;
  let lastStep = Infinity;
  let swipeAbove = Infinity;
  return ({ deltaX, deltaY, timeStamp }) => {
    const wait = timeStamp - at;
    const distance = Math.max(Math.abs(deltaX), Math.abs(deltaY));
    at = timeStamp;
    if (wait >= SWIPE_GAP_MS) {
      const mayRestart = wait <= WHEEL_LOCK_MS && lastStep <= FADING_STEP_PX && distance >= lastStep;
      swipeAbove = mayRestart ? Math.max(FADING_STEP_PX, lastStep * 2) : Infinity;
    }
    lastStep = distance;
    if (distance <= swipeAbove) return false;
    swipeAbove = Infinity;
    return true;
  };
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
