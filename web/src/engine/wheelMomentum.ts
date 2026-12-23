import { isDiscreteWheel, type WheelInput } from "./camera";

export type WheelTick = Omit<WheelInput, "x" | "y">;

export const WHEEL_GESTURE_GAP_MS = 150;
const SHORTEST_TICK_MS = 8;
const SAFARI_NOTCH_PX = 40;

export interface WheelMomentum {
  readonly ignoreRest: () => void;
  readonly read: (tick: WheelTick, at: number) => { readonly metaKey: boolean } | "ignored";
}

interface Scroll {
  readonly at: number;
  readonly size: number;
  readonly speed: number;
  readonly smallest: number;
  readonly heading: WheelTick;
  readonly metaKey: boolean;
  readonly isTrackpad: boolean;
}

const sizeOf = (tick: WheelTick): number => Math.hypot(tick.deltaX, tick.deltaY);

// why: Safari reports a mouse wheel notch as 40 px in pixel mode, too small for `isDiscreteWheel`, and Shift turns a notch sideways.
function isNotch(tick: WheelTick): boolean {
  const size = sizeOf(tick);
  if (tick.deltaX !== 0 && tick.deltaY !== 0) return false;
  return size % SAFARI_NOTCH_PX === 0 || isDiscreteWheel({ deltaMode: tick.deltaMode, deltaX: 0, deltaY: size });
}

const isSameWay = (a: WheelTick, b: WheelTick): boolean => a.deltaX * b.deltaX + a.deltaY * b.deltaY > 0;

// why: a busy page gets several ticks added into one, so a larger tick can still be slower. Rounding can also turn 1 px into 2.
const isSlowing = (scroll: Scroll, tick: WheelTick, at: number): boolean =>
  sizeOf(tick) <= Math.max(scroll.size, scroll.speed * (at - scroll.at), scroll.smallest + 1);

// why: a WheelEvent doesn't say if it is momentum. Momentum only slows down and never turns, so anything else is a real gesture.
const mayBeMomentum = (scroll: Scroll, tick: WheelTick, at: number): boolean =>
  scroll.isTrackpad && isSameWay(scroll.heading, tick) && isSlowing(scroll, tick, at);

const stillRunning = (scroll: Scroll | null, at: number): Scroll | null =>
  scroll && at - scroll.at <= WHEEL_GESTURE_GAP_MS ? scroll : null;

export function createWheelMomentum(): WheelMomentum {
  let scroll: Scroll | null = null;
  let rest: "ignored" | "keepsPanning" | null = null;

  const follow = (tick: WheelTick, at: number, running: Scroll | null): Scroll => {
    const size = sizeOf(tick);
    return {
      at,
      size,
      speed: size / Math.max(SHORTEST_TICK_MS, running ? at - running.at : Infinity),
      smallest: rest && running ? Math.min(running.smallest, size) : size,
      heading: rest && running ? running.heading : tick,
      metaKey: tick.metaKey,
      isTrackpad: running?.isTrackpad || !isNotch(tick),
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
      const running = stillRunning(scroll, at);
      if (!running || !mayBeMomentum(running, tick, at)) rest = null;
      else if (tick.metaKey && !running.metaKey) rest ??= "keepsPanning";
      scroll = follow(tick, at, running);
      return rest === "ignored" ? rest : { metaKey: tick.metaKey && !rest };
    },
  };
}
