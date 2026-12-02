import { describe, expect, it } from "vitest";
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
  });
});
