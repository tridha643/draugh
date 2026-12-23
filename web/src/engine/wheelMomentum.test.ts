import { describe, expect, it } from "vitest";
import { createWheelMomentum, WHEEL_GESTURE_GAP_MS, type WheelTick } from "./wheelMomentum";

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
