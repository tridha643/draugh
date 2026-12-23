import { isDiscreteWheel, type WheelInput } from "./camera";
import { FADING_STEP_PX, SWIPE_GAP_MS, WHEEL_GESTURE_GAP_MS } from "./wheelTarget";

export type WheelTick = Omit<WheelInput, "x" | "y">;

const SHORTEST_TICK_MS = 8;
const SAFARI_NOTCH_PX = 40;

export type WheelReading = { readonly metaKey: boolean } | "ignored";

export interface WheelMomentum {
  readonly ignoreRest: () => void;
  readonly read: (tick: WheelTick, at: number) => WheelReading;
}

interface Scroll {
  readonly at: number;
  readonly size: number;
  readonly speed: number;
  readonly smallest: number;
  readonly heading: WheelTick;
  readonly metaKey: boolean;
  readonly deltaMode: number;
  readonly isTrackpad: boolean;
}

const sizeOf = (tick: WheelTick): number => Math.hypot(tick.deltaX, tick.deltaY);

// why: Safari reports a mouse wheel notch as 40 px in pixel mode, too small for `isDiscreteWheel`, and Shift turns a notch sideways.
function isNotch(tick: WheelTick): boolean {
  const size = sizeOf(tick);
  return size % SAFARI_NOTCH_PX === 0 || isDiscreteWheel({ deltaMode: tick.deltaMode, deltaX: 0, deltaY: size });
}

// why: fast momentum starts with whole steps as big as a mouse notch, but a mouse can only change by a whole notch.
function isFading(scroll: Scroll, tick: WheelTick): boolean {
  const drop = scroll.size - sizeOf(tick);
  return tick.deltaMode === 0 && drop > 0 && drop < SAFARI_NOTCH_PX;
}

const isFromTrackpad = (scroll: Scroll, tick: WheelTick): boolean => scroll.isTrackpad || isFading(scroll, tick);

const isSameWay = (a: WheelTick, b: WheelTick): boolean => a.deltaX * b.deltaX + a.deltaY * b.deltaY > 0;

// why: a busy page gets several ticks added into one, so a larger tick can still be slower. Rounding can also turn 1 px into 2.
function isSlowing(scroll: Scroll, tick: WheelTick, at: number): boolean {
  const wait = at - scroll.at;
  // WebKit can deliver a step and a larger, combined step together, sometimes straddling a millisecond boundary.
  if (wait <= 1) return true;
  const hadFadedOut = wait >= SWIPE_GAP_MS && scroll.size <= FADING_STEP_PX;
  const merged = hadFadedOut ? 0 : scroll.speed * wait;
  return sizeOf(tick) <= Math.max(scroll.size, merged, scroll.smallest + 1);
}

// why: a WheelEvent doesn't say if it is momentum. Momentum only slows down and never turns, so anything else is a real gesture.
const mayBeMomentum = (scroll: Scroll, tick: WheelTick, at: number): boolean =>
  isFromTrackpad(scroll, tick) && isSameWay(scroll.heading, tick) && isSlowing(scroll, tick, at);

const stillRunning = (scroll: Scroll | null, tick: WheelTick, at: number): Scroll | null =>
  scroll?.deltaMode === tick.deltaMode && at - scroll.at <= WHEEL_GESTURE_GAP_MS ? scroll : null;

export function createWheelMomentum(): WheelMomentum {
  let scroll: Scroll | null = null;
  let rest: "ignored" | "keepsPanning" | null = null;

  const follow = (tick: WheelTick, at: number, running: Scroll | null): Scroll => {
    const size = sizeOf(tick);
    const held = rest ? running : null;
    return {
      at,
      size,
      speed: size / Math.max(SHORTEST_TICK_MS, running ? at - running.at : Infinity),
      smallest: Math.min(held?.smallest ?? size, size),
      heading: held?.heading ?? tick,
      metaKey: tick.metaKey,
      deltaMode: tick.deltaMode,
      isTrackpad: (running !== null && isFromTrackpad(running, tick)) || !isNotch(tick),
    };
  };

  return {
    ignoreRest: () => {
      rest = "ignored";
    },
    read: (tick, at) => {
      if (tick.ctrlKey) {
        scroll = null;
        return tick;
      }
      const running = stillRunning(scroll, tick, at);
      if (!running || !mayBeMomentum(running, tick, at)) rest = null;
      else if (tick.metaKey && !running.metaKey) rest ??= "keepsPanning";
      scroll = follow(tick, at, running);
      return rest === "ignored" ? rest : { metaKey: tick.metaKey && !rest };
    },
  };
}
