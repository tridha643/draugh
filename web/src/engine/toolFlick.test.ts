import { describe, expect, it } from "vitest";
import { FLICK_RADIUS_PX, flickedTool, flickOffset, LINE_FLICK, MORE_FLICK, SHAPE_FLICK } from "./toolFlick";

const from = { x: 300, y: 800 };
const toward = (angle: number, distance = FLICK_RADIUS_PX) => {
  const { x, y } = flickOffset(angle);
  const scale = distance / FLICK_RADIUS_PX;
  return { x: from.x + x * scale, y: from.y + y * scale };
};

describe("flickedTool", () => {
  it("picks the tool shown in the direction of the slide", () => {
    for (const slots of [MORE_FLICK, SHAPE_FLICK, LINE_FLICK]) {
      for (const { tool, angle } of slots) expect(flickedTool(slots, from, toward(angle))).toBe(tool);
    }
  });

  it("forgives a slide that is a little off, also straight left and past it", () => {
    expect(flickedTool(MORE_FLICK, from, toward(105))).toBe("text");
    expect(flickedTool(MORE_FLICK, from, toward(107))).toBe("erase");
    expect(flickedTool(MORE_FLICK, from, toward(-176))).toBe("lasso");
  });

  it("picks nothing for a slide that is too short, too long or the wrong way", () => {
    expect(flickedTool(MORE_FLICK, from, toward(122, 30))).toBeNull();
    expect(flickedTool(MORE_FLICK, from, toward(122, 34))).toBe("erase");
    expect(flickedTool(MORE_FLICK, from, toward(122, 210))).toBeNull();
    expect(flickedTool(MORE_FLICK, from, toward(45))).toBeNull();
    expect(flickedTool(LINE_FLICK, from, toward(180))).toBeNull();
  });
});
