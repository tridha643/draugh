import { describe, expect, it } from "vitest";
import type { InkShape } from "../types";
import { applyArrowPrefs, edgeLookFromPrefs, parseArrowPrefs } from "./arrowPrefs";

const arrow: InkShape = { id: "a", seed: 1, kind: "arrow", x1: 0, y1: 0, x2: 100, y2: 0 };

describe("arrow prefs", () => {
  it("parses only known style and routing values", () => {
    expect(parseArrowPrefs(null)).toEqual({});
    expect(parseArrowPrefs("not json")).toEqual({});
    expect(parseArrowPrefs('{"style":"smooth","routing":"elbow"}')).toEqual({ style: "smooth", routing: "elbow" });
    expect(parseArrowPrefs('{"style":"wobbly","routing":"zigzag"}')).toEqual({});
  });

  it("draws new arrows in the remembered style and routing, leaving other shapes alone", () => {
    expect(applyArrowPrefs(arrow, {})).toBe(arrow);
    expect(applyArrowPrefs(arrow, { style: "smooth" })).toMatchObject({ strokeStyle: "smooth" });
    expect(applyArrowPrefs(arrow, { routing: "elbow" })).toMatchObject({ routing: "elbow" });
    const curved = applyArrowPrefs(arrow, { style: "sketchy", routing: "curved" });
    expect(curved).toMatchObject({ strokeStyle: "sketchy", routing: "curved" });
    expect(curved.kind === "arrow" && curved.curve).toBeTruthy();
    const rect: InkShape = { ...arrow, kind: "rect" };
    expect(applyArrowPrefs(rect, { style: "smooth", routing: "elbow" })).toBe(rect);
  });

  it("hands new card connections only the fields the user picked", () => {
    expect(edgeLookFromPrefs({})).toEqual({});
    expect(edgeLookFromPrefs({ style: "sketchy", routing: "straight" })).toEqual({ style: "sketchy", routing: "straight" });
  });
});
