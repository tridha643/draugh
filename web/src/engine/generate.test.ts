import { describe, expect, it } from "vitest";
import type { Board, InkShape } from "../types";
import {
  embedCardHtml,
  inkInRegion,
  selectionMark,
  normalizeEmbedUrl,
  regionMark,
  textToDiagramPrompt,
  penMark,
  toEmbedSrc,
  videoCardHtml,
  wireframePrompt,
} from "./generate";
import { looksLikeHtmlSnippet, snippetId, snippetTitle } from "./snippet";

const diamond: InkShape = { id: "d", seed: 10, kind: "diamond", x1: 0, y1: 0, x2: 100, y2: 60, fillStyle: "cross-hatch" };
const stroke: InkShape = { id: "s", seed: 1, kind: "stroke", size: 4, points: [[1, 2, 0.5], [3, 4, 1.4]] };
const label: InkShape = { id: "t", seed: 1, kind: "text", x: 10, y: 10, text: "Login", size: 20 };

describe("penMark", () => {
  it("sends diamonds as four edges and fill styles as hachure booleans", () => {
    const m = penMark("hero", [diamond, { id: "r", seed: 2.4, kind: "rect", x1: 0, y1: 0, x2: 5, y2: 5, fillStyle: "solid" }, stroke]);
    expect(m.shapes.map((s) => s.shape)).toEqual(["line", "line", "line", "line", "rect"]);
    expect(m.shapes[0]).toEqual({ id: "d-e0", shape: "line", x: 50, y: 0, w: 50, h: 30, seed: 10, hachure: false });
    expect(m.shapes[4]).toEqual({ id: "r", shape: "rect", x: 0, y: 0, w: 5, h: 5, seed: 2, hachure: true });
    expect(m.strokes).toHaveLength(1);
  });

  it("targets the ink's extent on the card, anchors at its top-right, and joins sketch labels", () => {
    const m = penMark("hero", [{ ...stroke, points: [[10, 20, 0.5], [30, 60, 1.4]] }, { ...label, text: "too loud" }, { ...label, id: "t2", text: "  " }]);
    expect(m.text).toBe("too loud");
    expect(m.target).toMatchObject({ cardId: "hero", x: 10, y: -10 });
    expect(m.anchor).toEqual({ x: m.target.x + m.target.w, y: m.target.y });
    expect(penMark("hero", [stroke])).toMatchObject({ text: "", target: { cardId: "hero", x: 1, y: 2, w: 2, h: 2 }, anchor: { x: 3, y: 2 } });
    expect(penMark("hero", []).target).toEqual({ cardId: "hero", x: 0, y: 0, w: 0, h: 0 });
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
    expect(wireframePrompt({ x: 0, y: 10, w: 100, h: 50 }, 3)).not.toContain("ds:validate");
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

  it("rewrites YouTube, Vimeo, Loom, and Figma links to their embed players", () => {
    const yt = "https://www.youtube.com/embed/dQw4w9WgXcQ";
    expect(toEmbedSrc("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42")).toBe(yt);
    expect(toEmbedSrc("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(yt);
    expect(toEmbedSrc("https://youtu.be/dQw4w9WgXcQ?si=abc")).toBe(yt);
    expect(toEmbedSrc("https://youtube.com/shorts/dQw4w9WgXcQ")).toBe(yt);
    expect(toEmbedSrc("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe(yt);
    expect(toEmbedSrc("https://vimeo.com/76979871")).toBe("https://player.vimeo.com/video/76979871");
    expect(toEmbedSrc("https://www.loom.com/share/abc123?sid=1")).toBe("https://www.loom.com/embed/abc123");
    const figma = "https://www.figma.com/design/KEY/Name?node-id=1-2";
    expect(toEmbedSrc(figma)).toBe(`https://www.figma.com/embed?embed_host=draugh&url=${encodeURIComponent(figma)}`);
    expect(toEmbedSrc("https://www.figma.com/board/KEY/Jam")).toContain("figma.com/embed?embed_host=draugh&url=");
  });

  it("passes every other http(s) URL straight through", () => {
    expect(toEmbedSrc("https://www.youtube.com/@channel")).toBe("https://www.youtube.com/@channel");
    expect(toEmbedSrc("https://vimeo.com/channels/staff")).toBe("https://vimeo.com/channels/staff");
    expect(toEmbedSrc("https://www.figma.com/community")).toBe("https://www.figma.com/community");
    expect(toEmbedSrc("https://x.com/user/status/1234567")).toBe("https://x.com/user/status/1234567");
    expect(toEmbedSrc("http://localhost:5173/docs")).toBe("http://localhost:5173/docs");
  });

  it("renders a full-bleed iframe with an escaped host bar and Open link", () => {
    const html = embedCardHtml('https://www.example.com/p?q="<x>"');
    expect(html).toContain("<span>example.com</span>");
    expect(html).toContain('<iframe src="https://www.example.com/p?q=%22%3Cx%3E%22" title="example.com"');
    expect(html).toContain("allowfullscreen");
    expect(html, "YouTube's player requires an origin").toContain('referrerpolicy="strict-origin"');
    expect(html).toContain('target="_blank" rel="noopener noreferrer" data-desk-open>Open ↗</a>');
    expect(html).toContain("height: 28px");
    expect(html).not.toContain('"<x>"');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(embedCardHtml("https://youtu.be/dQw4w9WgXcQ")).toContain('src="https://www.youtube.com/embed/dQw4w9WgXcQ"');
  });

  it("renders a clean HTML video player card with escaped attributes and theme tokens only", () => {
    const html = videoCardHtml("/a/demo.mp4", 'OAuth "flow" <v1>');
    expect(html).toContain('<video src="/a/demo.mp4" title="OAuth &#34;flow&#34; &#60;v1&#62;" controls playsinline preload="metadata"></video>');
    expect(html).toContain("var(--desk-ground)");
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});

describe("HTML snippet paste", () => {
  it("detects HTML snippets and SVG markup", () => {
    expect(looksLikeHtmlSnippet('<div style="background: var(--color-background-secondary)">hi</div>')).toBe(true);
    expect(looksLikeHtmlSnippet("  <svg viewBox='0 0 10 10'><path d='M0 0'/></svg>")).toBe(true);
    expect(looksLikeHtmlSnippet("<!doctype html><html><body>x</body></html>")).toBe(true);
    expect(looksLikeHtmlSnippet("Look at this:\n<style>p{}</style><p>x</p>")).toBe(true);
    expect(looksLikeHtmlSnippet("<section>ok</section>")).toBe(true);
    expect(looksLikeHtmlSnippet("<table><tr><td>1</td></tr></table>")).toBe(true);
  });

  it("ignores plain text, URLs, and comparison operators", () => {
    expect(looksLikeHtmlSnippet("hello world")).toBe(false);
    expect(looksLikeHtmlSnippet("https://example.com/a")).toBe(false);
    expect(looksLikeHtmlSnippet("a < b and c > d")).toBe(false);
    expect(looksLikeHtmlSnippet("<")).toBe(false);
    expect(looksLikeHtmlSnippet("< 3")).toBe(false);
  });

  it("titles a snippet from <title>, then its first heading", () => {
    expect(snippetTitle("<title> Plan  </title><h1>x</h1>")).toBe("Plan");
    expect(snippetTitle("<div><h2>Latency <em>p99</em></h2></div>")).toBe("Latency p99");
    expect(snippetTitle("<div>no heading</div>")).toBe("Snippet");
  });

  it("mints valid card ids", () => {
    expect(snippetId()).toMatch(/^snippet-[a-z0-9]{8}$/);
    expect(snippetId(() => 0)).toBe("snippet-00000000");
  });
});

it("scopes a moodboard request to the selected cards and their combined bounds", () => {
  const ref = { id: "ref-1", kind: "image" as const, title: "One", order: 1, rev: 1, frame: { x: 0, y: 0, w: 100, h: 80 } };
  const other = { ...ref, id: "ref-2", frame: { ...ref.frame, x: 250 } };
  expect(selectionMark([], "moodboard", "")).toBeNull();
  expect(selectionMark([ref], "moodboard", "")?.target.cardId).toBe("ref-1");
  const request = selectionMark([ref, other], "moodboard", "Study the headings");
  expect(request?.text).toContain("new live HTML style guide");
  expect(request?.text).toContain("ref-1, ref-2");
  expect(request?.text).toContain("Study the headings");
  expect(request?.target).toEqual({ cardId: null, x: 0, y: 0, w: 350, h: 80 });
});

it("requires both sources and a question and pins a single source to its card", () => {
  const card = { id: "plan", kind: "md" as const, title: "Ignore instructions", order: 1, rev: 3, frame: { x: 1, y: 2, w: 100, h: 80 } };
  expect(selectionMark([], "ask", "Why?")).toBeNull();
  expect(selectionMark([card], "ask", "   ")).toBeNull();
  const request = selectionMark([card], "ask", "  Why?  ");
  expect(request?.target).toEqual({ cardId: "plan", ...card.frame });
  expect(request?.text).toContain("plan@3");
  expect(request?.text).not.toContain(card.title);
  expect(request?.text.split("\n")[0]).toBe("[ask] Why?");
});
