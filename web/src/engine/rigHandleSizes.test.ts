import { describe, expect, it } from "vitest";
import { handleHitOffset, MOUSE_HANDLES, shownBoxHandles, TOUCH_HANDLES } from "./rigHandleSizes";

describe("resize handles", () => {
  it("centers a mouse handle on its corner", () => {
    expect(handleHitOffset("nw", MOUSE_HANDLES)).toEqual({ x: -9, y: -9 });
    expect(handleHitOffset("se", MOUSE_HANDLES)).toEqual({ x: -9, y: -9 });
  });

  it("grows a touch handle away from the card, 10px over it at most", () => {
    expect(handleHitOffset("nw", TOUCH_HANDLES)).toEqual({ x: -34, y: -34 });
    expect(handleHitOffset("se", TOUCH_HANDLES)).toEqual({ x: -10, y: -10 });
    expect(handleHitOffset("n", TOUCH_HANDLES)).toEqual({ x: -22, y: -34 });
    expect(handleHitOffset("w", TOUCH_HANDLES)).toEqual({ x: -34, y: -22 });
  });

  it.each(["rotate", "start", "end", "waypoint-0"] as const)("centers the round %s handle", (handle) => {
    expect(handleHitOffset(handle, TOUCH_HANDLES)).toEqual({ x: -22, y: -22 });
  });

  it("leaves a small card one touch corner, so nearby cards stay tappable", () => {
    expect(shownBoxHandles(139, 88, TOUCH_HANDLES)).toEqual(["se"]);
    expect(shownBoxHandles(140, 88, TOUCH_HANDLES)).toEqual(["n", "s", "nw", "ne", "se", "sw"]);
    expect(shownBoxHandles(300, 200, TOUCH_HANDLES)).toHaveLength(8);
    expect(shownBoxHandles(20, 20, MOUSE_HANDLES)).toEqual(["nw", "ne", "se", "sw"]);
  });
});
