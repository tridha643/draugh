import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mermaidCardMarkdown as peleFreeCardMarkdown } from "./mermaid";
import { mermaidCardMarkdown, renderMermaidSvg } from "./peleMermaid";

describe("peleMermaid", () => {
  it("renders flowcharts and other diagram types as themeable Pele SVG", () => {
    const flow = renderMermaidSvg("flowchart TD\n  A[Sketch] --> B{Ready?}");
    expect(flow).toMatch(/^<svg [^>]*class="pele pele-flowchart"/);
    expect(flow).toContain("var(--pele-fg");
    expect(flow).toContain(">Sketch</text>");
    expect(renderMermaidSvg("sequenceDiagram\n  A->>B: hi")).toContain("pele-sequence");
  });

  it("returns null for empty or invalid source and escapes diagram text", () => {
    expect(renderMermaidSvg("   ")).toBeNull();
    expect(renderMermaidSvg("not a diagram ((")).toBeNull();
    const svg = renderMermaidSvg('flowchart LR\n  A["<script>x</script>"] --> B') ?? "";
    expect(svg).not.toContain("<script>");
  });

  it("wraps source as a single mermaid fence for a Markdown card", () => {
    expect(mermaidCardMarkdown("  flowchart LR\n A --> B \n")).toBe("```mermaid\nflowchart LR\n A --> B\n```\n");
    expect(mermaidCardMarkdown).toBe(peleFreeCardMarkdown);
  });
});

describe("pele edge-label knockout", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

  it("targets the label pill and text Pele actually draws", () => {
    const svg = renderMermaidSvg("flowchart TD\n  A[Start] -->|yes please| B[End]") ?? "";
    expect(svg).toMatch(/<g class="pele-edge-label"[^>]*><rect [^>]*fill="var\(--_bg\)"\/><text [^>]*>yes please<\/text><\/g>/);
    // Labels draw after the edge strokes, so a solid pill and a text halo knock the strokes out.
    expect(svg.indexOf('class="pele-edge-labels"')).toBeGreaterThan(svg.indexOf('class="pele-edges"'));
  });

  it("fills the pill and haloes the text with the ground, and scales the SVG into its box", () => {
    expect(css).toContain(".gen-dialog__preview .pele-edge-label rect {\n  fill: var(--ground);\n}");
    expect(css).toContain(
      ".gen-dialog__preview .pele-edge-label text {\n  paint-order: stroke;\n  stroke: var(--ground);\n  stroke-width: 6px;\n  stroke-linejoin: round;\n}",
    );
    expect(css).toContain(".gen-dialog__preview svg {\n  display: block;\n  max-width: 100%;\n  height: auto;\n}");
  });
});
