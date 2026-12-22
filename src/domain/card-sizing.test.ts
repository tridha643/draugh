import { describe, expect, it } from "vitest";
import { AUTOFIT_HYSTERESIS_PX, CARD_SIZE_POLICY, clampAutoHeight, snapHeight } from "./card-sizing.ts";

describe("domain/card-sizing", () => {
  it("pins the per-kind envelopes the guide and the web client promise", () => {
    expect(CARD_SIZE_POLICY).toEqual({
      md: { w: 560, seedH: 320, minH: 140, maxH: 880, mode: "auto" },
      diff: { w: 680, seedH: 320, minH: 140, maxH: 760, mode: "auto" },
      html: { w: 640, seedH: 400, minH: 160, maxH: 1400, mode: "auto" },
      "x-post": { w: 440, seedH: 300, minH: 180, maxH: 680, mode: "fixed" },
      image: { w: 560, seedH: 420, minH: 48, maxH: 560, mode: "fixed" },
      trace: { w: 520, seedH: 320, minH: 120, maxH: 720, mode: "auto" },
      shader: { w: 520, seedH: 360, minH: 360, maxH: 360, mode: "fixed" },
      code: { w: 640, seedH: 240, minH: 96, maxH: 900, mode: "auto" },
      terminal: { w: 680, seedH: 240, minH: 96, maxH: 760, mode: "auto" },
      json: { w: 560, seedH: 320, minH: 96, maxH: 880, mode: "auto" },
    });
    expect(AUTOFIT_HYSTERESIS_PX).toBe(4);
  });

  it("snaps heights up to the 4px rhythm", () => {
    expect([0, 1, 4, 5, 8.2].map(snapHeight)).toEqual([0, 4, 4, 8, 12]);
  });

  it("clamps a measured height into the kind's envelope after snapping", () => {
    expect(clampAutoHeight("md", 10)).toBe(140);
    expect(clampAutoHeight("md", 141)).toBe(144);
    expect(clampAutoHeight("md", 2000)).toBe(880);
    expect(clampAutoHeight("html", 1500)).toBe(1400);
    expect(clampAutoHeight("x-post", 100)).toBe(180);
  });
});
