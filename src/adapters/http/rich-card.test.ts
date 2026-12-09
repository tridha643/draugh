import { beforeAll, describe, expect, it } from "vitest";
import { CARD_FONT, RICH_CARD_CSS, lazy, renderDiffCard, renderMarkdownCard } from "./rich-card.ts";

const MAIN = "http://127.0.0.1:4242";

const DOC = `# Launch plan

Intro with \`inline()\` code and a [link](https://example.com).

| Step | Owner |
| ---- | ----- |
| Ship | tri   |

- [x] draft
- [ ] review

> Quoted note

---

\`\`\`ts
const answer: number = 42;
\`\`\`

\`\`\`mermaid
flowchart TD
  A[Sketch] --> B{Ready?}
\`\`\`
`;

describe("adapters/http/rich-card renderMarkdownCard", () => {
  let html = "";
  beforeAll(async () => {
    html = await renderMarkdownCard(DOC, MAIN);
  });

  it("renders GFM structure inside the desk-md article", () => {
    expect(html.startsWith('<article class="desk-md">')).toBe(true);
    expect(html).toContain('<h1 data-markdown="h1">Launch plan</h1>');
    expect(html).toContain('<th data-markdown="th">Step</th>');
    expect(html).toContain('<td data-markdown="td">Ship</td>');
    expect(html).toMatch(/<input[^>]*checked[^>]*type="checkbox"/);
    expect(html).toContain('<blockquote data-markdown="blockquote">');
    expect(html).toContain('<hr data-markdown="hr">');
    expect(html).toContain('<code data-markdown="code">inline()</code>');
    expect(html).toContain('href="https://example.com"');
  });

  it("highlights fenced code with light/dark token variables and no copy controls", () => {
    expect(html).toContain('data-language="ts"');
    expect(html).toMatch(/<span style="--hls-dark:#[0-9a-f]{6};--hls-light:#[0-9a-f]{6}">const /);
    expect(html).not.toContain("data-code-action");
    expect(html).not.toContain('data-markdown="line-numbers"');
  });

  it("renders mermaid fences as Pele SVG and keeps invalid diagrams as code", async () => {
    expect(html).toMatch(/<div data-markdown="mermaid"><svg [^>]*class="pele pele-flowchart"/);
    expect(html).toContain(">Sketch</text>");
    const broken = await renderMarkdownCard("```mermaid\nnot a diagram ((\n```\n", MAIN);
    expect(broken).not.toContain("<svg");
    expect(broken).toContain('class="language-mermaid"');
    expect(broken).toContain("a diagram </span>");
  });

  it("drops raw HTML and unsafe URLs", async () => {
    const evil = await renderMarkdownCard(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n[x](javascript:alert(3)) ![i](http://plain.example/a.png)',
      MAIN,
    );
    expect(evil).not.toMatch(/<script|onerror|javascript:|<img src="x"|http:\/\/plain/);
  });

  it("serves /a/ images from the main origin and keeps https images", async () => {
    const imgs = await renderMarkdownCard("![a](/a/abc123) ![b](https://cdn.example/b.png)", MAIN);
    expect(imgs).toContain(`src="${MAIN}/a/abc123"`);
    expect(imgs).toContain('src="https://cdn.example/b.png"');
    const sneaky = await renderMarkdownCard(
      "![c](http://plain.example/a/b.png) ![d](http://plain.example/https://x.png)",
      MAIN,
    );
    expect(sneaky).not.toContain("plain.example");
  });

  it("renders finished Markdown literally and prefixes footnote ids", async () => {
    const html = await renderMarkdownCard("a **b\n\nNote[^1]\n\n[^1]: foot", MAIN);
    expect(html).toContain("a **b</p>");
    expect(await renderMarkdownCard("trailing **open", MAIN)).toContain("trailing **open</p>");
    expect(html).toContain('href="#desk-md-fn-1"');
    expect(html).toContain('id="desk-md-fn-1"');
  });
});

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 export { a, b };
`;

describe("adapters/http/rich-card renderDiffCard", () => {
  it("renders each file as a declarative shadow root with highlighted unified lines", async () => {
    const html = await renderDiffCard(PATCH);
    expect(html.startsWith('<section class="desk-diff"><diffs-container class="desk-diff__file">')).toBe(true);
    expect(html).toContain('<template shadowrootmode="open">');
    expect(html).toContain('data-diff-type="single"');
    expect(html).toContain("<bdi>src/a.ts</bdi>");
    expect(html).toContain('data-line-type="change-addition"');
    expect(html).toContain('data-line-type="change-deletion"');
    expect(html).toMatch(/--diffs-token-light:#[0-9a-f]{6}/);
  });

  it("renders one shadow root per file of a multi-file patch", async () => {
    const html = await renderDiffCard(`${PATCH}${PATCH.replaceAll("src/a.ts", "src/b.ts")}`);
    expect(html).toContain('</template></diffs-container><diffs-container class="desk-diff__file">');
    expect(html).toContain("<bdi>src/b.ts</bdi>");
  });

  it("shows text that is not a patch as escaped plain text", async () => {
    const html = await renderDiffCard("just <b>words</b>");
    expect(html).toBe(
      '<section class="desk-diff"><pre class="desk-text desk-diff__raw">just &lt;b&gt;words&lt;/b&gt;</pre></section>',
    );
  });
});

describe("adapters/http/rich-card RICH_CARD_CSS", () => {
  it("sets Instrument Sans on prose, code, diagrams, and diff lines", () => {
    expect(CARD_FONT.startsWith('"Instrument Sans"')).toBe(true);
    expect(RICH_CARD_CSS).toContain(`--desk-font:${CARD_FONT}`);
    expect(RICH_CARD_CSS).toContain(".desk-md code{font-family:var(--desk-font)");
    expect(RICH_CARD_CSS).toContain(
      ".desk-md pre{margin:0;padding:14px 16px;overflow-x:auto;font:400 13.5px/1.6 var(--desk-font)",
    );
    expect(RICH_CARD_CSS).toContain("--pele-font:var(--desk-font)");
    expect(RICH_CARD_CSS).toContain("--diffs-font-family:var(--desk-font)");
  });

  it("maps Pele and diff colors onto the live palette roles", () => {
    expect(RICH_CARD_CSS).toContain("--pele-fg:var(--desk-ink)");
    expect(RICH_CARD_CSS).toContain("--pele-accent:var(--desk-accent)");
    expect(RICH_CARD_CSS).toContain("--diffs-light-bg:var(--desk-surface)");
    expect(RICH_CARD_CSS).toContain("color:light-dark(var(--hls-light,inherit),var(--hls-dark,inherit))");
  });

  it("scales Mermaid SVGs into the card and knocks edge strokes out behind edge labels", async () => {
    expect(RICH_CARD_CSS).toContain(
      ".desk-md [data-markdown=mermaid] svg{display:block;min-width:0;max-width:100%;height:auto}",
    );
    expect(RICH_CARD_CSS).toContain(".pele-edge-label rect{fill:var(--desk-ground)}");
    expect(RICH_CARD_CSS).toContain(
      ".pele-edge-label text{paint-order:stroke;stroke:var(--desk-ground);stroke-width:6px;stroke-linejoin:round}",
    );
    // The selectors above must hit Pele's real markup: label groups holding a pill rect and its text.
    const html = await renderMarkdownCard("```mermaid\nflowchart TD\n  A -->|yes| B\n```\n", "http://main");
    expect(html).toMatch(/<g class="pele-edge-label"[^>]*><rect [^>]*\/><text [^>]*>yes<\/text><\/g>/);
  });
});

describe("adapters/http/rich-card lazy", () => {
  it("runs the loader once, on first use, and shares its promise", async () => {
    let calls = 0;
    const load = lazy(async () => {
      calls += 1;
      return calls;
    });
    expect(calls).toBe(0);
    const first = load();
    expect(load()).toBe(first);
    expect(await first).toBe(1);
    expect(await load()).toBe(1);
    expect(calls).toBe(1);
  });
});
