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

export const WHEEL_GESTURE_GAP_MS = 150;
export const SWIPE_GAP_MS = 80;
export const FADING_STEP_PX = 3;

type WheelStep = Pick<WheelEvent, "deltaX" | "deltaY" | "timeStamp" | "clientX" | "clientY">;
const distance = (step: WheelStep) => Math.max(Math.abs(step.deltaX), Math.abs(step.deltaY));

const pointerMoved = (a: WheelStep, b: WheelStep) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) > 2;

// why: Safari hides gesture phases, but the pointer can move between swipes while momentum is still running.
function swipeStart(last: WheelStep, step: WheelStep, ramp: WheelStep | undefined): WheelStep | undefined {
  const wait = step.timeStamp - last.timeStamp;
  if (wait > WHEEL_LOCK_MS) return undefined;
  if (pointerMoved(last, step)) return last;
  if (wait < SWIPE_GAP_MS) return ramp;
  return distance(last) <= FADING_STEP_PX && distance(step) >= distance(last) ? last : undefined;
}

// why: a busy page can combine several 60 Hz ticks into one. A slower step in the same direction needs a second sample.
function couldBeMerged(last: WheelStep, step: WheelStep): boolean {
  const wait = step.timeStamp - last.timeStamp;
  if (wait >= WHEEL_GESTURE_GAP_MS || pointerMoved(last, step)) return false;
  const sameWay = last.deltaX * step.deltaX + last.deltaY * step.deltaY > 0;
  return sameWay && distance(step) < distance(last) * (wait * 60 / 1000);
}

export function createSwipeDetector(): (event: WheelStep) => boolean {
  let previous: WheelStep | undefined;
  let ramp: WheelStep | undefined;
  return ({ deltaX, deltaY, timeStamp, clientX, clientY }) => {
    const last = previous;
    const step = { deltaX, deltaY, timeStamp, clientX, clientY };
    previous = step;
    if (!last) return false;
    ramp = swipeStart(last, step, ramp);
    if (!ramp || distance(step) <= Math.max(FADING_STEP_PX, distance(ramp) * 2)) return false;
    if (ramp === last && couldBeMerged(last, step)) return false;
    const reversing = ramp.deltaX * deltaX + ramp.deltaY * deltaY < 0;
    const fresh = ramp === last || !reversing || pointerMoved(ramp, step);
    ramp = undefined;
    return fresh;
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
