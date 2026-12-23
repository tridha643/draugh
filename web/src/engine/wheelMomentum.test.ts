import { describe, expect, it } from "vitest";
import { WHEEL_GESTURE_GAP_MS } from "./wheelTarget";
import { createWheelMomentum, type WheelTick } from "./wheelMomentum";

const TICK_MS = 16;
const COAST = [60, 57, 54, 51, 46, 41, 36, 30];

function scroll() {
  const momentum = createWheelMomentum();
  let now = 1000;
  const tick = (deltaY: number, init: Partial<WheelTick> = {}, wait = TICK_MS) => {
    now += wait;
    const read = momentum.read({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, metaKey: false, ...init }, now);
    return read === "ignored" ? "drop" : read.metaKey ? "zoom" : "pan";
  };
  const coast = () => [4, 22, 48, ...COAST].map((deltaY) => tick(deltaY));
  return { ...momentum, tick, coast };
}

const each = <T,>(times: number, run: () => T): T[] => Array.from({ length: times }, run);

describe("createWheelMomentum", () => {
  it("drops the rest of a coast, down to its uneven last pixels", () => {
    const { tick, coast, ignoreRest } = scroll();
    expect(new Set(coast())).toEqual(new Set(["pan"]));
    ignoreRest();
    expect(new Set([30, 24, 24, 17, 9, 4, 2, 1, 2, 1, 1].map((d) => tick(d)))).toEqual(new Set(["drop"]));
  });

  it("drops ticks a busy page added into one", () => {
    const { tick, coast, ignoreRest } = scroll();
    coast();
    ignoreRest();
    expect(tick(28)).toBe("drop");
    expect(tick(27 + 25 + 23 + 21, {}, 4 * TICK_MS)).toBe("drop");
    expect(tick(19)).toBe("drop");
  });

  it.each([
    ["speeds up", 40, {}, TICK_MS],
    ["reverses", -3, {}, TICK_MS],
    ["turns", 0, { deltaX: 3 }, TICK_MS],
    ["starts after a pause", 20, {}, WHEEL_GESTURE_GAP_MS + 1],
  ])("lets a new gesture through when it %s, and keeps it", (_how, deltaY, init, wait) => {
    const { tick, coast, ignoreRest } = scroll();
    coast();
    ignoreRest();
    expect(tick(29)).toBe("drop");
    expect(tick(deltaY, init, wait)).toBe("pan");
    expect(tick(deltaY / 2, { deltaX: 1 })).toBe("pan");
  });

  const starts = [
    ["Fit", false, "pan"],
    ["⌘", true, "zoom"],
  ] as const;

  describe.each(starts)("after %s", (_name, metaKey, fresh) => {
    const pan = (deltas: readonly number[]) => {
      const { tick, ignoreRest } = scroll();
      deltas.forEach((d) => tick(d));
      if (!metaKey) ignoreRest();
      return (deltaY: number, wait = TICK_MS, deltaMode = 0) => tick(deltaY, { metaKey, deltaMode }, wait);
    };
    const held = metaKey ? "pan" : "drop";

    it("keeps a WebKit coast when the second tick in a batch combines several steps", () => {
      const { tick, ignoreRest } = scroll();
      tick(13);
      tick(12, {}, 0);
      if (!metaKey) ignoreRest();
      const recordedBatches = [
        [35, 11, 10], [34, 9, 8], [36, 7, 7], [33, 6, 5], [36, 5, 8], [53, 4, 6],
        [52, 3, 4], [50, 2, 4], [55, 1, 2], [53, 1, 2], [53, 1, 3], [67, 1, 3],
      ] as const;
      for (const [wait, first, second] of recordedBatches) {
        expect([tick(first, { metaKey }, wait), tick(second, { metaKey }, 0)]).toEqual([held, held]);
      }
      expect(tick(24, { metaKey })).toBe(fresh);
    });

    it("lets every step of a steady new swipe through once the last one faded out", () => {
      const tick = pan([30, 12, 3, 1]);
      expect([tick(6, 100), ...each(4, () => tick(6))]).toEqual(Array(5).fill(fresh));
    });

    it.each([0, 1])("lets a new swipe interrupt a coast after a pair %d ms apart", (gap) => {
      const tick = pan([13, 12, 6]);
      expect([tick(3, 52), tick(4, 0), tick(2, 50), tick(4, gap)]).toEqual(Array(4).fill(held));
      expect([tick(10, 40), tick(10, 0), tick(10, 33)]).toEqual([fresh, fresh, fresh]);
    });

    it.each([
      [[30, 12, 3, 1], 1, 100, held],
      [[13, 12, 6], 10, 1, held],
      [[30, 12, 3, 1], 6, 6, fresh],
      [[30, 12, 3, 1], 40, 4, fresh],
      [[30, 12, 3], 4, 80, held],
      [[30, 12, 3], 5, 80, fresh],
      [[30, 12, 3], 14, 79, held],
      [[30, 12, 4], 20, 80, held],
      [[4, 22, 48], 48, TICK_MS, held],
      [[20, 10, -20, -18], -16, TICK_MS, held],
      [[30, 28], 20, WHEEL_GESTURE_GAP_MS, held],
    ])("reads %j then %d px after %d ms as %s", (deltas, deltaY, wait, expected) => {
      expect(pan(deltas)(deltaY, wait)).toBe(expected);
    });

    it("lets a mouse wheel that scrolls by lines through", () => {
      const tick = pan([30, 12, 3, 1]);
      expect(each(4, () => tick(3, 20, 1))).toEqual(Array(4).fill(fresh));
    });

    it.each([[[60, 57, 54, 51]], [[60]]])("holds a coast whose first steps are as big as mouse notches (%j)", (deltas) => {
      const tick = pan(deltas);
      expect([46, 41, 36, 30].map((d) => tick(d))).toEqual(Array(4).fill(held));
    });

    it.each([[[120, 80], [80, 40, 40]], [[200, 100], [100, 100]], [[100, 120], [120, 120]]])("lets mouse notches that change speed through (%j)", (notches, more) => {
      const tick = pan(notches);
      expect(more.map((d) => tick(d))).toEqual(more.map(() => fresh));
    });

    it("lets line steps that slow down through", () => {
      const { tick, ignoreRest } = scroll();
      [5, 4].forEach((d) => tick(d, { deltaMode: 1 }));
      if (!metaKey) ignoreRest();
      expect([3, 2].map((d) => tick(d, { metaKey, deltaMode: 1 }))).toEqual([fresh, fresh]);
    });
  });

  it("lets a slow new gesture through by its third tick", () => {
    const { tick, coast, ignoreRest } = scroll();
    coast();
    ignoreRest();
    expect([1, 1, 2, 3, 4].map((d) => tick(d))).toEqual(["drop", "drop", "drop", "pan", "pan"]);
  });

  it.each([100, 40])("never drops %s px mouse wheel notches", (notch) => {
    const { tick, ignoreRest } = scroll();
    each(3, () => tick(notch, {}, 40));
    ignoreRest();
    expect(each(3, () => tick(notch, {}, 40))).toEqual(["pan", "pan", "pan"]);
    expect(each(3, () => tick(notch, { metaKey: true }, 40))).toEqual(["zoom", "zoom", "zoom"]);
    expect(tick(0, { deltaX: notch })).toBe("pan");
    ignoreRest();
    expect(tick(0, { deltaX: notch })).toBe("pan");
  });

  it("lets a pinch through at once", () => {
    const { tick, coast, ignoreRest } = scroll();
    coast();
    ignoreRest();
    expect(tick(2, { ctrlKey: true })).toBe("pan");
    expect(tick(1, { ctrlKey: true, metaKey: true })).toBe("zoom");
  });

  it("keeps a coast panning when ⌘ goes down, until a real ⌘-scroll", () => {
    const { tick, coast } = scroll();
    coast();
    expect([28, 20, 11].map((d) => tick(d, { metaKey: true }))).toEqual(["pan", "pan", "pan"]);
    expect([18, 12, 6].map((d) => tick(d, { metaKey: true }))).toEqual(["zoom", "zoom", "zoom"]);
  });

  it("zooms from the first tick when ⌘ was down before the scroll", () => {
    const { tick, coast } = scroll();
    coast();
    expect(tick(3, { metaKey: true }, WHEEL_GESTURE_GAP_MS + 1)).toBe("zoom");
    expect([12, 8, 2].map((d) => tick(d, { metaKey: true }))).toEqual(["zoom", "zoom", "zoom"]);
  });
});
