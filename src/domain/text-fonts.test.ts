import { expect, it } from "vitest";
import { wrapLabel, growLabel } from "./text-fonts.ts";

it("wraps at spaces according to the label width and keeps explicit lines and offsets", () => {
  expect(wrapLabel("a bc def ghi j k lm\nbbb ccccc dddd", 20)).toBe("a bc def\nghi j k\nlm\nbbb\nccccc\ndddd");
  expect(wrapLabel("1234567890 a", 154)).toBe("1234567890\na");
  expect(wrapLabel("1234567890 a", 168)).toBe("1234567890 a");
  expect(wrapLabel("a  bbb\n\nx y", 0)).toBe("a  bbb\n\nx y");
});
it("only grows labeled boxes downwards when requested, preserving reversed corners", () => {
  const box = { x1: 180, y1: 10, x2: 12, y2: 35, autoSize: true, label: "1234567890 a" };
  expect(growLabel(box)).toEqual({ ...box, y2: 61 });
  expect(growLabel({ ...box, y1: 35, y2: 10, label: "one\ntwo" })).toEqual({
    ...box,
    y1: 88,
    y2: 10,
    label: "one\ntwo",
  });
  expect(growLabel({ ...box, y2: 10 })).toMatchObject({ y1: 10, y2: 61 });
  expect(growLabel({ ...box, x2: 32 }).y2).toBe(88);
  expect(growLabel({ ...box, y2: 90 }).y2).toBe(90);
  const exact = { ...box, y2: 61 };
  expect(growLabel(exact)).toBe(exact);
  expect(growLabel({ ...box, autoSize: false }).y2).toBe(35);
  expect(growLabel({ ...box, label: "" }).y2).toBe(35);
});
