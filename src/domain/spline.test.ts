import { expect, it } from "vitest";
import { waypointBounds } from "./spline.ts";

it("encloses both endpoints and intermediate knots regardless of drawing direction", () => {
  const line = { x1: 58, y1: -15, x2: 4, y2: 23 };
  expect(waypointBounds(line)).toEqual({ x: 4, y: -15, w: 54, h: 38 });
  expect(
    waypointBounds({
      ...line,
      waypoints: [
        { x: -2, y: 76 },
        { x: 64, y: -29 },
      ],
    }),
  ).toEqual({
    x: -2,
    y: -29,
    w: 66,
    h: 105,
  });
});
