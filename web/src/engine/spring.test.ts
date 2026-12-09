import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled, runSpring, SPRINGS, stepSpring, trackVelocity, VELOCITY_WINDOW_MS, type SpringConfig, type SpringState } from "./spring";

const OVERDAMPED: SpringConfig = { stiffness: 200, damping: 60, mass: 1 };
const REGIMES: readonly (readonly [string, SpringConfig])[] = [
  ["underdamped", SPRINGS.snappy],
  ["critically damped", SPRINGS.settle],
  ["overdamped", OVERDAMPED],
];

/** Positions sampled every 8ms for one second, starting at rest at 0 and heading to 100. */
const trajectory = (config: SpringConfig, from: SpringState = { position: 0, velocity: 0 }): number[] => {
  const out: number[] = [];
  let s = from;
  for (let i = 0; i < 125; i++) {
    s = stepSpring(s, 100, config, 8);
    out.push(s.position);
  }
  return out;
};

describe("stepSpring", () => {
  it.each(REGIMES)("is exact for any frame time (%s): ten 16ms steps equal one 160ms step", (_, config) => {
    const from = { position: -40, velocity: 900 };
    let stepped = from;
    for (let i = 0; i < 10; i++) stepped = stepSpring(stepped, 60, config, 16);
    const once = stepSpring(from, 60, config, 160);
    expect(stepped.position).toBeCloseTo(once.position, 6);
    expect(stepped.velocity).toBeCloseTo(once.velocity, 4);
  });

  it.each(REGIMES)("reports velocity as the derivative of position (%s)", (_, config) => {
    const from = { position: 10, velocity: -300 };
    const a = stepSpring(from, 0, config, 50);
    const b = stepSpring(from, 0, config, 50.01);
    expect((b.position - a.position) / 0.00001).toBeCloseTo(a.velocity, 0);
  });

  it.each(REGIMES)("stays put at rest on its target and changes nothing in zero time (%s)", (_, config) => {
    expect(stepSpring({ position: 100, velocity: 0 }, 100, config, 500)).toEqual({ position: 100, velocity: 0 });
    expect(stepSpring({ position: 3, velocity: 7 }, 100, config, 0)).toEqual({ position: 3, velocity: 7 });
  });

  it("the snappy spring overshoots by a hair, then lands within half a pixel in under 400ms", () => {
    const path = trajectory(SPRINGS.snappy);
    const peak = Math.max(...path);
    expect(peak).toBeGreaterThan(100);
    expect(peak).toBeLessThan(103);
    expect(Math.abs((path[49] ?? 0) - 100)).toBeLessThan(0.5);
  });

  it.each([
    ["critically damped", SPRINGS.settle],
    ["overdamped", OVERDAMPED],
  ] as const)("a %s spring approaches monotonically and never passes its target", (_, config) => {
    const path = trajectory(config);
    expect(Math.max(...path)).toBeLessThanOrEqual(100);
    path.slice(1).forEach((p, i) => expect(p).toBeGreaterThanOrEqual(path[i] ?? 0));
  });

  it("carries a released flick's momentum: a fast start travels further before turning back", () => {
    const still = trajectory(SPRINGS.settle, { position: 0, velocity: 0 });
    const flung = trajectory(SPRINGS.settle, { position: 0, velocity: -2000 });
    expect(Math.min(...flung)).toBeLessThan(-10);
    expect(Math.min(...still)).toBeGreaterThanOrEqual(0);
  });
});

describe("isSettled", () => {
  it("needs both closeness (under 0.5px) and stillness (under 10px/s)", () => {
    expect(isSettled({ position: 100.49, velocity: 9.9 }, 100)).toBe(true);
    expect(isSettled({ position: 99.51, velocity: -9.9 }, 100)).toBe(true);
    expect(isSettled({ position: 100.5, velocity: 0 }, 100)).toBe(false);
    expect(isSettled({ position: 100, velocity: 10 }, 100)).toBe(false);
    expect(isSettled({ position: 100, velocity: -10 }, 100)).toBe(false);
  });
});

describe("runSpring", () => {
  let frames: Map<number, FrameRequestCallback>;
  let clock: number;
  const flush = (ms = 16): void => {
    clock += ms;
    const due = [...frames];
    frames.clear();
    for (const [, cb] of due) cb(clock);
  };
  const install = (): void => {
    frames = new Map();
    clock = 0;
    let id = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => frames.delete(handle));
  };
  afterEach(() => vi.unstubAllGlobals());

  it("animates frame by frame and lands exactly on its target at rest", () => {
    install();
    const seen: SpringState[] = [];
    runSpring({ position: 0, velocity: 0 }, 48, SPRINGS.snappy, (s) => seen.push(s));
    for (let i = 0; i < 60 && frames.size > 0; i++) flush();
    expect(frames.size).toBe(0);
    expect(seen.length).toBeGreaterThan(5);
    expect(seen[0]?.position).toBeGreaterThan(0);
    expect(seen[0]?.position).toBeLessThan(48);
    expect(seen.at(-1)).toEqual({ position: 48, velocity: 0 });
  });

  it("stops scheduling frames once cancelled", () => {
    install();
    const seen: SpringState[] = [];
    const cancel = runSpring({ position: 0, velocity: 0 }, 48, SPRINGS.snappy, (s) => seen.push(s));
    flush();
    cancel();
    flush();
    expect(seen).toEqual([stepSpring({ position: 0, velocity: 0 }, 48, SPRINGS.snappy, 16)]);
    expect(frames.size).toBe(0);
  });

  it("integrates a long stall (a backgrounded tab) as one 64ms step instead of jumping to the end", () => {
    install();
    const seen: SpringState[] = [];
    runSpring({ position: 0, velocity: 0 }, 100, SPRINGS.settle, (s) => seen.push(s));
    flush(16);
    flush(5000);
    const first = stepSpring({ position: 0, velocity: 0 }, 100, SPRINGS.settle, 16);
    expect(seen[1]).toEqual(stepSpring(first, 100, SPRINGS.settle, 64));
  });
});

describe("trackVelocity", () => {
  it("measures px per second across the samples in its window", () => {
    let w = trackVelocity([], { t: 0, x: 0 });
    w = trackVelocity(w.samples, { t: 20, x: -10 });
    w = trackVelocity(w.samples, { t: 40, x: -30 });
    expect(w.velocity).toBeCloseTo(-750);
  });

  it("drops samples older than the window, so only the end of a drag decides a flick", () => {
    let w = trackVelocity([], { t: 0, x: 0 });
    w = trackVelocity(w.samples, { t: 400, x: 0 });
    w = trackVelocity(w.samples, { t: 400 + VELOCITY_WINDOW_MS, x: 50 });
    expect(w.samples).toEqual([
      { t: 400, x: 0 },
      { t: 400 + VELOCITY_WINDOW_MS, x: 50 },
    ]);
    expect(w.velocity).toBeCloseTo(500);
  });

  it("reads zero for a lone sample or no elapsed time", () => {
    expect(trackVelocity([], { t: 10, x: 5 }).velocity).toBe(0);
    expect(trackVelocity([{ t: 10, x: 0 }], { t: 10, x: 5 }).velocity).toBe(0);
  });
});
