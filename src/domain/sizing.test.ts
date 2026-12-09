import { describe, expect, it } from "vitest";
import {
  AUTOFIT_HYSTERESIS_PX,
  CARD_SIZE_POLICY,
  clampAutoHeight,
  estimateInitialHeight,
  resolveFrame,
  snapHeight,
} from "./sizing.ts";

const lines = (count: number, text = "short line"): string => Array.from({ length: count }, () => text).join("\n");

describe("domain/sizing policy", () => {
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

describe("domain/sizing estimateInitialHeight", () => {
  it("estimates code from 20px rows plus a 60px header and padding", () => {
    expect(estimateInitialHeight("code", lines(10), 640)).toBe(260);
    expect(estimateInitialHeight("code", "x", 640)).toBe(96);
    expect(estimateInitialHeight("code", lines(100), 640)).toBe(900);
  });

  it("estimates terminal output from 19px rows plus a 56px title bar and padding", () => {
    expect(estimateInitialHeight("terminal", lines(10), 680)).toBe(248);
    expect(estimateInitialHeight("terminal", lines(100), 680)).toBe(760);
  });

  it("seeds json and other unestimated kinds at their policy height", () => {
    expect(estimateInitialHeight("json", lines(100), 560)).toBe(320);
    expect(estimateInitialHeight("html", lines(100), 640)).toBe(400);
  });

  it("estimates Markdown from wrapped 25px lines plus 64px of padding", () => {
    expect(estimateInitialHeight("md", lines(10), 560)).toBe(316);
    // 560px fits 60 characters a line, so 61 characters wrap to two lines.
    expect(estimateInitialHeight("md", `${lines(9)}\n${"x".repeat(61)}`, 560)).toBe(340);
    expect(estimateInitialHeight("md", `${lines(9)}\n${"x".repeat(60)}`, 560)).toBe(316);
    expect(estimateInitialHeight("md", `${lines(9)}\n${"x".repeat(61)}`, 576)).toBe(316);
    // Blank lines still take a line.
    expect(estimateInitialHeight("md", "a\n\n\n\n\nb", 560)).toBe(216);
  });

  it("never estimates fewer than 24 characters a line on narrow cards", () => {
    expect(estimateInitialHeight("md", lines(6, "y".repeat(48)), 100)).toBe(364);
  });

  it("adds 340px per Mermaid fence and 20px extra per Markdown table row", () => {
    expect(estimateInitialHeight("md", "intro\n```mermaid\nA-->B\n```", 560)).toBe(504);
    expect(estimateInitialHeight("md", "intro ```mermaid\nA-->B\nC\n```", 560)).toBe(164);
    expect(estimateInitialHeight("md", "| a | b |\n|---|---|\n| 1 | 2 |", 560)).toBe(200);
    expect(estimateInitialHeight("md", "prose | a | b |\nline 2\nline 3\nline 4", 560)).toBe(164);
    expect(estimateInitialHeight("md", "| a | b | trailing\nline 2\nline 3\nline 4", 560)).toBe(164);
  });

  it("clamps Markdown into its envelope", () => {
    expect(estimateInitialHeight("md", "# hi", 560)).toBe(140);
    expect(estimateInitialHeight("md", lines(100), 560)).toBe(880);
  });

  it("estimates diffs from 21px rows, 40px per file header, and 32px of padding", () => {
    expect(estimateInitialHeight("diff", `--- a/x\n+++ b/x\n${lines(8, "+x")}`, 680)).toBe(284);
    expect(estimateInitialHeight("diff", lines(10, "+x"), 680)).toBe(244);
    expect(estimateInitialHeight("diff", lines(1, "+x"), 680)).toBe(140);
  });

  it("estimates traces from 64px of header and padding plus 36px per inline step", () => {
    const trace = (count: number) =>
      JSON.stringify({ steps: Array.from({ length: count }, () => ({ kind: "tool", title: "Bash ls" })) });
    expect(estimateInitialHeight("trace", trace(5), 520)).toBe(244);
    expect(estimateInitialHeight("trace", trace(2), 520)).toBe(136);
    expect(estimateInitialHeight("trace", trace(1), 520)).toBe(120);
    expect(estimateInitialHeight("trace", "not json", 520)).toBe(120);
    expect(estimateInitialHeight("trace", trace(40), 520)).toBe(720);
  });

  it("uses the seed height for kinds a server cannot lay out", () => {
    expect(estimateInitialHeight("html", lines(400), 640)).toBe(400);
    expect(estimateInitialHeight("shader", "", 520)).toBe(360);
  });
});

describe("domain/sizing resolveFrame", () => {
  it("places a frameless card at the origin with the kind default", () => {
    expect(resolveFrame("md", "# hi", undefined)).toEqual({
      x: 0,
      y: 0,
      w: 560,
      h: 140,
      zIndex: 0,
      heightMode: "auto",
    });
    expect(resolveFrame("html", "<p>x</p>", undefined)).toEqual({
      x: 0,
      y: 0,
      w: 640,
      h: 400,
      zIndex: 0,
      heightMode: "auto",
    });
    expect(resolveFrame("shader", "", undefined)).toEqual({
      x: 0,
      y: 0,
      w: 520,
      h: 360,
      zIndex: 0,
      heightMode: "fixed",
    });
    expect(resolveFrame("x-post", "{}", undefined)).toMatchObject({ w: 440, h: 300, heightMode: "fixed" });
    expect(resolveFrame("trace", "{}", undefined)).toMatchObject({ w: 520, h: 120, heightMode: "auto" });
    expect(resolveFrame("trace", "{}", { x: 0, y: 0, h: 400 })).toMatchObject({ h: 400, heightMode: "fixed" });
  });

  it("seeds h from the content at the requested width when only the position is given", () => {
    expect(resolveFrame("md", lines(10), { x: 4, y: 8, w: 900, zIndex: 2 })).toEqual({
      x: 4,
      y: 8,
      w: 900,
      h: 316,
      zIndex: 2,
      heightMode: "auto",
    });
  });

  it("keeps an explicit h: fixed for HTML, still auto-fit for Markdown and diffs, unless heightMode says otherwise", () => {
    expect(resolveFrame("html", "", { x: 0, y: 0, w: 800, h: 500 })).toMatchObject({ h: 500, heightMode: "fixed" });
    expect(resolveFrame("md", "", { x: 0, y: 0, h: 500 })).toMatchObject({ w: 560, h: 500, heightMode: "auto" });
    expect(resolveFrame("diff", "", { x: 0, y: 0, h: 500 })).toMatchObject({ w: 680, heightMode: "auto" });
    expect(resolveFrame("md", "", { x: 0, y: 0, h: 500, heightMode: "fixed" })).toMatchObject({ heightMode: "fixed" });
    expect(resolveFrame("html", "", { x: 0, y: 0, heightMode: "fixed" })).toMatchObject({
      h: 400,
      heightMode: "fixed",
    });
  });

  it("sizes image cards to the asset's aspect ratio with the longer side at most 560px", () => {
    const image = (naturalWidth: unknown, naturalHeight: unknown) =>
      resolveFrame("image", JSON.stringify({ url: "/a/i.png", naturalWidth, naturalHeight }), undefined);
    expect(image(1120, 560)).toMatchObject({ w: 560, h: 280, heightMode: "fixed" });
    expect(image(300, 1200)).toMatchObject({ w: 140, h: 560 });
    expect(image(100, 50)).toMatchObject({ w: 100, h: 50 });
    expect(image(10, 5)).toMatchObject({ w: 64, h: 48 });
    expect(image(1121, 561)).toMatchObject({ w: 560, h: 280 });
  });

  it("adds a 32px caption row under captioned images", () => {
    const image = (extra: Record<string, unknown>) =>
      resolveFrame(
        "image",
        JSON.stringify({ url: "/a/i.png", naturalWidth: 100, naturalHeight: 50, ...extra }),
        undefined,
      );
    expect(image({ caption: "Login screen" })).toMatchObject({ w: 100, h: 82 });
    expect(image({ caption: "" })).toMatchObject({ w: 100, h: 50 });
    expect(image({ caption: 3 })).toMatchObject({ w: 100, h: 50 });
    expect(resolveFrame("image", JSON.stringify({ caption: "x" }), undefined)).toMatchObject({ w: 560, h: 452 });
  });

  it("falls back to the image default for content without a usable natural size", () => {
    const fallback = { w: 560, h: 420 };
    expect(resolveFrame("image", "not json", undefined)).toMatchObject(fallback);
    expect(resolveFrame("image", "null", undefined)).toMatchObject(fallback);
    expect(resolveFrame("image", JSON.stringify({ naturalWidth: "1", naturalHeight: 2 }), undefined)).toMatchObject(
      fallback,
    );
    expect(resolveFrame("image", JSON.stringify({ naturalWidth: 1, naturalHeight: "2" }), undefined)).toMatchObject(
      fallback,
    );
    expect(resolveFrame("image", JSON.stringify({ naturalWidth: 0, naturalHeight: 2 }), undefined)).toMatchObject(
      fallback,
    );
    expect(resolveFrame("image", JSON.stringify({ naturalWidth: 2, naturalHeight: 0 }), undefined)).toMatchObject(
      fallback,
    );
    expect(resolveFrame("image", JSON.stringify({ naturalWidth: 400 }), { x: 0, y: 0, w: 200 })).toMatchObject({
      w: 200,
      h: 420,
    });
  });
});
