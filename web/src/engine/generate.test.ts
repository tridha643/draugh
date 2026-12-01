import { describe, expect, it } from "vitest";
import type { Board, InkShape } from "../types";
import { embedCardHtml, inkInRegion, normalizeEmbedUrl, regionMark, textToDiagramPrompt, toWireShapes, wireframePrompt } from "./generate";

const diamond: InkShape = { id: "d", seed: 10, kind: "diamond", x1: 0, y1: 0, x2: 100, y2: 60, fillStyle: "cross-hatch" };
const stroke: InkShape = { id: "s", seed: 1, kind: "stroke", size: 4, points: [[1, 2, 0.5], [3, 4, 1.4]] };
const label: InkShape = { id: "t", seed: 1, kind: "text", x: 10, y: 10, text: "Login", size: 20 };

describe("toWireShapes", () => {
  it("sends diamonds as four edges and bucket fills as hachure booleans", () => {
    const wire = toWireShapes([diamond, { id: "r", seed: 2, kind: "rect", x1: 0, y1: 0, x2: 5, y2: 5, fillStyle: "solid" }, stroke]);
    expect(wire.map((s) => s.kind)).toEqual(["line", "line", "line", "line", "rect", "stroke"]);
    expect(wire[0]).toMatchObject({ id: "d-e0", x1: 50, y1: 0, x2: 100, y2: 30 });
    expect(wire[4]).toMatchObject({ fill: true });
    expect(wire[4]).not.toHaveProperty("fillStyle");
  });
});

describe("regionMark", () => {
  it("builds a CreateMarkRequest with clamped pressure, rough shapes and sketch labels", () => {
    const m = regionMark("[wireframe-to-code] go", { x: 0, y: 0, w: 200, h: 100 }, null, [diamond, stroke, label]);
    expect(m.target).toEqual({ cardId: null, x: 0, y: 0, w: 200, h: 100 });
    expect(m.anchor).toEqual({ x: 200, y: 0 });
    expect(m.strokes).toEqual([{ id: "s", size: 4, points: [{ x: 1, y: 2, pressure: 0.5 }, { x: 3, y: 4, pressure: 1 }] }]);
    expect(m.shapes).toHaveLength(4);
    expect(m.shapes[0]).toMatchObject({ shape: "line", x: 50, y: 0, w: 50, h: 30, seed: 10 });
    expect(m.text).toBe("[wireframe-to-code] go\n\nSketch labels: Login");
    expect(regionMark("x", { x: 0, y: 0, w: 0, h: 0 }, "c1", []).target).toMatchObject({ cardId: "c1", w: 1, h: 1 });
  });

  it("collects ink touching the region and tags prompts", () => {
    const b: Board = { cards: [], frames: [], edges: [], marks: [], ink: [diamond, { ...label, x: 900 }], seq: 0 };
    expect(inkInRegion(b, { x: 0, y: 0, w: 50, h: 50 }).map((s) => s.id)).toEqual(["d"]);
    expect(textToDiagramPrompt("  login flow ")).toMatch(/^\[text-to-diagram\][\s\S]*login flow$/);
    expect(wireframePrompt({ x: 0, y: 10, w: 100, h: 50 }, 3)).toContain("x=148, y=10");
  });
});

describe("web embed", () => {
  it("normalizes urls and refuses non-http schemes", () => {
    expect(normalizeEmbedUrl("example.com/a")).toBe("https://example.com/a");
    expect(normalizeEmbedUrl(" http://x.dev ")).toBe("http://x.dev/");
    expect(normalizeEmbedUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeEmbedUrl("two words")).toBeNull();
    expect(normalizeEmbedUrl("")).toBeNull();
  });

  it("escapes the url into a token-only card", () => {
    const html = embedCardHtml('https://www.example.com/p?q="<x>"');
    expect(html).toContain("<h1>example.com<span");
    expect(html).not.toContain('"<x>"');
    expect(html).toContain("border-radius: 3px");
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});
