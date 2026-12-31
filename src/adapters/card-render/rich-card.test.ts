import { beforeAll, describe, expect, it } from "vitest";
import { repairMermaidLabels } from "./mermaid-labels.ts";
import { cardWriteView } from "../../domain/views.ts";
import { makeCard } from "../../../test/fakes.ts";
import { CARD_FONT, RICH_CARD_CSS } from "./rich-card-css.ts";
import {
  hasMermaidFence,
  mermaidDiagnostics,
  mermaidProblem,
  renderMarkdownCard,
  withCardDiagnostics,
} from "./markdown-card.ts";
import { loadOnce } from "./card-toolbar.ts";
import { renderCodeCard, renderTerminalCard, resolveCarriageReturns } from "./rich-card.ts";
import { renderDiffCard } from "./diff-card.ts";
import { renderJsonCard } from "./json-card.ts";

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

describe("adapters/card-render/rich-card renderMarkdownCard", () => {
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
    const broken = await renderMarkdownCard("```mermaid\nflowchart TD\n  A[x] --> B{\n```\n", MAIN);
    expect(broken).not.toContain("<svg");
    expect(broken).toContain(
      '<div data-markdown="mermaid-error" class="desk-mermaid-error" role="note"><p class="desk-mermaid-error__title">Mermaid diagram did not render · line 2, column 14</p><pre class="desk-mermaid-error__message">Parse error on line 2:',
    );
    expect(broken).toContain(
      '<pre class="desk-mermaid-error__source"><code>flowchart TD\n  A[x] --&gt; B{\n</code></pre></div>',
    );
    const unknown = await renderMarkdownCard("```mermaid\nnot a diagram ((\n```\n", MAIN);
    expect(unknown).toContain(
      '<p class="desk-mermaid-error__title">Mermaid diagram did not render</p><pre class="desk-mermaid-error__message">No diagram type detected for the given text.</pre>',
    );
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

  it("renders inline and display math while keeping code literal", async () => {
    const math = await renderMarkdownCard("$x^2$\n\n$$x+1$$\n\n`$x$`", MAIN);
    expect(math).toContain('data-markdown="math"');
    expect(math).toContain('data-markdown="math-display"');
    expect(math).toContain(">$x$</code>");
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

describe("adapters/card-render/rich-card renderDiffCard", () => {
  it("renders each file as a declarative shadow root with highlighted unified lines", async () => {
    const html = await renderDiffCard(PATCH);
    expect(
      html.startsWith('<section class="desk-diff" data-layout="unified"><diffs-container class="desk-diff__file">'),
    ).toBe(true);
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
      '<section class="desk-diff" data-layout="unified"><pre class="desk-text desk-diff__raw">just &lt;b&gt;words&lt;/b&gt;</pre></section>',
    );
  });

  it("renders the split layout side by side", async () => {
    const unified = await renderDiffCard(PATCH, "unified");
    const split = await renderDiffCard(PATCH, "split");
    expect(unified).toContain('data-layout="unified"');
    expect(unified).toContain('<code data-code="" data-unified="">');
    expect(split).toContain('data-layout="split"');
    expect(split).toContain('data-diff-type="split"');
    expect(split).toContain('<code data-code="" data-deletions="">');
    expect(split).toContain('<code data-code="" data-additions="">');
  });

  it("diffs structured before/after files, one shadow root each", async () => {
    const files = [
      { filename: "src/a.ts", before: "const a = 1;\n", after: "const a = 2;\n" },
      { filename: "notes.txt", before: "x\n", after: "y\n", language: "md" },
    ];
    const html = await renderDiffCard(JSON.stringify({ files }));
    expect(html.startsWith('<section class="desk-diff" data-layout="unified"><diffs-container')).toBe(true);
    expect(html).toContain("<bdi>src/a.ts</bdi>");
    expect(html).toContain("<bdi>notes.txt</bdi>");
    expect(html.match(/<diffs-container /g)).toHaveLength(2);
    expect(html).toContain('data-line-type="change-addition"');
    expect(html).toMatch(/--diffs-token-light:#[0-9a-f]{6}/);
  });

  it("keeps JSON that is not a files list on the patch path", async () => {
    for (const content of ['{"files":[]}', '{"files":[{"filename":"a"}]}', '{"patch":"x"}']) {
      const html = await renderDiffCard(content);
      expect(html).toContain('<pre class="desk-text desk-diff__raw">');
    }
  });

  it("renders a before/after pair whose language @pierre/highlights does not know as plain lines", async () => {
    const files = [{ filename: "a.ts", before: "a", after: "b", language: "not-a-language" }];
    const html = await renderDiffCard(JSON.stringify({ files }));
    expect(html).toContain("<bdi>a.ts</bdi>");
    expect(html).not.toContain("desk-diff__raw");
  });
});

describe("adapters/card-render/rich-card code language", () => {
  it("uses meta.language, else the filename extension, when @pierre/highlights knows it", async () => {
    const codeLanguage = async (meta: Parameters<typeof renderCodeCard>[1]) =>
      /desk-code__lang">([^<]*)/.exec(await renderCodeCard("x", meta))?.[1] ?? null;
    expect(await codeLanguage(undefined)).toBeNull();
    expect(await codeLanguage({})).toBeNull();
    expect(await codeLanguage({ language: "TS" })).toBe("ts");
    expect(await codeLanguage({ language: "python", filename: "a.ts" })).toBe("python");
    expect(await codeLanguage({ language: "nope", filename: "a.ts" })).toBeNull();
    expect(await codeLanguage({ filename: "src/A.PY" })).toBe("py");
    expect(await codeLanguage({ filename: "Makefile" })).toBeNull();
    expect(await codeLanguage({ filename: "notes.ts.bak" })).toBeNull();
    expect(await codeLanguage({ filename: "a.ts" })).toBe("ts");
  });
});

describe("adapters/card-render/rich-card renderCodeCard", () => {
  it("numbers highlighted rows from lineStart under a filename:range and language header", async () => {
    const html = await renderCodeCard("const a = 1;\nconst b = 2;\n", { filename: "src/a.ts", lineStart: 9 });
    expect(html).toContain('<section class="desk-code" style="--desk-code-gutter:2ch">');
    expect(html).toContain(
      '<header class="desk-code__head"><span class="desk-code__file">src/a.ts<span class="desk-code__range">:9-10</span></span><span class="desk-code__lang">ts</span><button class="desk-code__copy" type="button">Copy</button></header>',
    );
    expect(html).toContain(
      '<span class="desk-code__row"><span class="desk-code__num">9</span><span class="desk-code__text"><span style="--hls-dark:',
    );
    expect(html).toContain('<span class="desk-code__num">10</span>');
    expect(html).not.toContain('<span class="desk-code__num">11</span>');
    expect(html).toMatch(
      /<span style="--hls-dark:#[0-9a-f]{6};--hls-light:#[0-9a-f]{6}">const <\/span><span style="--hls-dark:#[0-9a-f]{6};--hls-light:#[0-9a-f]{6}">a <\/span>/,
    );
  });

  it("shows plain escaped rows and a line range when there is no known language or filename", async () => {
    const html = await renderCodeCard("x <y>\r\ny", undefined);
    expect(html).toContain('<header class="desk-code__head"><span class="desk-code__range">lines 1-2</span><button');
    expect(html).not.toContain("desk-code__lang");
    expect(html).toContain(
      '<span class="desk-code__num">1</span><span class="desk-code__text">x &lt;y&gt;</span></span><span class="desk-code__row"><span class="desk-code__num">2</span><span class="desk-code__text">y</span>',
    );
  });

  it("escapes filenames and keeps exactly the source rows", async () => {
    const html = await renderCodeCard("a\nb\n\n", { filename: "<x>.txt" });
    expect(html).toContain('<span class="desk-code__file">&lt;x&gt;.txt<span class="desk-code__range">:1-3</span>');
    expect(html.match(/desk-code__row/g)).toHaveLength(3);
  });

  it("wires Copy to the host clipboard with the exact, script-safe source", async () => {
    const html = await renderCodeCard("if (a < b) {}\n</script>\n", { language: "ts" });
    expect(html).toContain('const code = "if (a \\u003c b) {}\\n\\u003c/script>";');
    expect(html).toContain('document.querySelector(".desk-code__copy")');
    expect(html).toContain("window.desk.copyToClipboard(code)");
    expect(html).toContain('button.textContent = "Copied"');
    expect(html).toContain('button.parentElement.addEventListener("click"');
    expect(html).toContain("if (event.target !== button && getSelection().toString()) return;");
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe("adapters/card-render/rich-card renderTerminalCard", () => {
  it("resolves carriage returns: the last non-empty segment of a line wins", () => {
    expect(resolveCarriageReturns("a\r\nb")).toBe("a\nb");
    expect(resolveCarriageReturns("10%\r50%\r100%\ndone")).toBe("100%\ndone");
    expect(resolveCarriageReturns("spinner done\r")).toBe("spinner done");
    expect(resolveCarriageReturns("\r\r")).toBe("");
    expect(resolveCarriageReturns("plain")).toBe("plain");
  });

  it("renders ANSI SGR colors and styles as escaped spans in titled terminal chrome", async () => {
    const html = await renderTerminalCard(
      "\u001b[31mred\u001b[0m <b>\n\u001b[1;4;32mok\u001b[0m\n",
      undefined,
      "npm <test>",
    );
    expect(html).toContain(
      '<section class="desk-term"><header class="desk-term__bar"><span class="desk-term__dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="desk-term__title">npm &lt;test&gt;</span></header>',
    );
    expect(html).toContain('<div class="desk-term__scroll"><pre class="desk-term__body"><span style="color:#');
    expect(html).toContain(" &lt;b&gt;</span>\n<span ");
    expect(html).toMatch(/font-weight:bold;text-decoration:underline">ok<\/span><\/pre>/);
    expect(html).not.toContain("\u001b");
  });

  it("drops overwritten progress output and applies the cols width hint", async () => {
    const html = await renderTerminalCard("10%\r100%", { cols: 80 }, "t");
    expect(html).toContain('<pre class="desk-term__body" style="width:80ch">');
    expect(html).toContain(">100%</span>");
    expect(html).not.toContain("10%<");
  });
});

describe("adapters/card-render/rich-card renderJsonCard", () => {
  const value = { name: "a<b", n: 1.5, ok: false, none: null, tags: ["x"], deep: { more: { most: [1] } }, empty: [] };
  const html = renderJsonCard(JSON.stringify(value));

  it("summarizes the root and offers expand and collapse all", () => {
    expect(html).toContain(
      '<header class="desk-json__bar"><span class="desk-json__summary">object · 7 keys</span><span class="desk-json__actions"><button type="button" data-json-toggle="expand">Expand all</button><button type="button" data-json-toggle="collapse">Collapse all</button></span></header>',
    );
    expect(html).toContain('const open = button.dataset.jsonToggle === "expand"');
    expect(html).toContain('document.querySelectorAll("details.desk-json__node")) node.open = open;');
    expect(renderJsonCard("[1]")).toContain('<span class="desk-json__summary">array · 1 item</span>');
    expect(renderJsonCard('"s"')).toContain('<span class="desk-json__summary">string</span>');
    expect(renderJsonCard("7")).toContain('<span class="desk-json__summary">number</span>');
    expect(renderJsonCard("true")).toContain('<span class="desk-json__summary">boolean</span>');
    expect(renderJsonCard("null")).toContain('<span class="desk-json__summary">null</span>');
  });

  it("types and escapes every value", () => {
    expect(html).toContain(
      '<div class="desk-json__row"><span class="desk-json__k">&quot;name&quot;</span><span class="desk-json__p">: </span><span class="desk-json__v desk-json__v--string">&quot;a&lt;b&quot;</span></div>',
    );
    expect(html).toContain(
      '&quot;a&lt;b&quot;</span></div><div class="desk-json__row"><span class="desk-json__k">&quot;n&quot;</span>',
    );
    expect(html).toContain('<span class="desk-json__v desk-json__v--number">1.5</span>');
    expect(html).toContain('<span class="desk-json__v desk-json__v--boolean">false</span>');
    expect(html).toContain('<span class="desk-json__v desk-json__v--null">null</span>');
    expect(html).toContain(
      '<div class="desk-json__row"><span class="desk-json__i">0</span><span class="desk-json__v desk-json__v--string">&quot;x&quot;</span></div>',
    );
    expect(html).toContain(
      '<div class="desk-json__row"><span class="desk-json__k">&quot;empty&quot;</span><span class="desk-json__p">: </span><span class="desk-json__p">[]</span></div>',
    );
    expect(renderJsonCard("{}")).toContain(
      '<div class="desk-json__tree"><div class="desk-json__row"><span class="desk-json__p">{}</span></div></div>',
    );
  });

  it("nests containers as collapsible details, open for the first two levels, with counts", () => {
    expect(html).toContain(
      '<div class="desk-json__tree"><details class="desk-json__node" open><summary><span class="desk-json__p">{</span><span class="desk-json__count">7 keys</span><span class="desk-json__p desk-json__shut">}</span></summary><div class="desk-json__children">',
    );
    expect(html).toContain(
      '<details class="desk-json__node" open><summary><span class="desk-json__k">&quot;tags&quot;</span><span class="desk-json__p">: </span><span class="desk-json__p">[</span><span class="desk-json__count">1 item</span><span class="desk-json__p desk-json__shut">]</span></summary>',
    );
    expect(html).toContain(
      '<details class="desk-json__node"><summary><span class="desk-json__k">&quot;more&quot;</span><span class="desk-json__p">: </span><span class="desk-json__p">{</span><span class="desk-json__count">1 key</span>',
    );
    expect(html).toContain('</div><span class="desk-json__p">]</span></details>');
    expect(html).toContain(
      '<details class="desk-json__node"><summary><span class="desk-json__k">&quot;most&quot;</span>',
    );
  });

  it("renders containers past the depth cap as one compact leaf", () => {
    const nested = `${"[".repeat(60)}1${"]".repeat(60)}`;
    const deep = renderJsonCard(nested);
    expect(deep.match(/<details /g)).toHaveLength(48);
    expect(deep).toContain(`<span class="desk-json__v desk-json__v--deep">${"[".repeat(12)}1${"]".repeat(12)}</span>`);
  });

  it("shows invalid JSON as escaped raw text under a notice", () => {
    expect(renderJsonCard("{nope <b>")).toBe(
      '<section class="desk-json"><p class="desk-json__invalid">Not valid JSON; showing the raw text.</p><pre class="desk-json__raw">{nope &lt;b&gt;</pre></section>',
    );
  });
});

describe("adapters/card-render/rich-card RICH_CARD_CSS", () => {
  it("sets Instrument Sans on prose, code, diagrams, and diff lines, unless the palette names a code font", () => {
    expect(CARD_FONT.startsWith('"Instrument Sans"')).toBe(true);
    expect(RICH_CARD_CSS).toContain(`--desk-font:${CARD_FONT}`);
    expect(RICH_CARD_CSS).toContain(".desk-md code{font-family:var(--desk-code-font,var(--desk-font))");
    expect(RICH_CARD_CSS).toContain(
      ".desk-md pre{margin:0;padding:14px 16px;overflow-x:auto;font:400 13.5px/1.6 var(--desk-code-font,var(--desk-font))",
    );
    expect(RICH_CARD_CSS).toContain("--pele-font:var(--desk-font)");
    expect(RICH_CARD_CSS).toContain("--diffs-font-family:var(--desk-code-font,var(--desk-font))");
  });

  it("maps Pele and diff colors onto the live palette roles", () => {
    expect(RICH_CARD_CSS).toContain("--pele-fg:var(--desk-ink)");
    expect(RICH_CARD_CSS).toContain("--pele-accent:var(--desk-accent)");
    expect(RICH_CARD_CSS).toContain("--diffs-light-bg:var(--desk-surface)");
    expect(RICH_CARD_CSS).toContain("color:light-dark(var(--hls-light,inherit),var(--hls-dark,inherit))");
  });

  it("styles code, terminal, and JSON surfaces on the palette roles", () => {
    const mono = "var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)";
    expect(RICH_CARD_CSS).toContain(
      `.desk-code__body{margin:0;padding:12px 0;overflow-x:auto;font:400 13px/20px ${mono}`,
    );
    expect(RICH_CARD_CSS).toContain(
      ".desk-code__text span[style]{color:light-dark(var(--hls-light,inherit),var(--hls-dark,inherit))}",
    );
    expect(RICH_CARD_CSS).toContain(
      ".desk-code__num{padding-right:14px;text-align:right;color:var(--desk-soft);opacity:0.7;user-select:none",
    );
    expect(RICH_CARD_CSS).toContain(
      "--desk-term-bg:var(--desk-term-canvas,color-mix(in srgb,#0b0b0f 92%,var(--desk-accent)))",
    );
    expect(RICH_CARD_CSS).toContain("html:has(.desk-term),html:has(.desk-term) body{background:var(--desk-term-bg)}");
    expect(RICH_CARD_CSS).toContain(";color-scheme:dark}");
    expect(RICH_CARD_CSS).toContain(
      ".desk-json__node[open]>summary>:is(.desk-json__count,.desk-json__shut){display:none}",
    );
    expect(RICH_CARD_CSS).toContain(".desk-json__v--string{color:var(--color-text-success,var(--desk-ink))}");
  });

  it("scales Mermaid SVGs into the card and knocks edge strokes out behind edge labels", async () => {
    expect(RICH_CARD_CSS).toContain(
      ".desk-md [data-markdown=mermaid] svg{display:block;min-width:0;max-width:100%;height:auto}",
    );
    expect(RICH_CARD_CSS).toContain(".pele-edge-label rect{fill:var(--desk-ground)}");
    expect(RICH_CARD_CSS).toContain(
      ".pele-edge-label text{paint-order:stroke;stroke:var(--desk-ground);stroke-width:6px;stroke-linejoin:round}",
    );
    const html = await renderMarkdownCard("```mermaid\nflowchart TD\n  A -->|yes| B\n```\n", "http://main");
    expect(html).toMatch(/<g class="pele-edge-label"[^>]*><rect [^>]*\/><text [^>]*>yes<\/text><\/g>/);
  });
});

describe("adapters/card-render/rich-card lazy", () => {
  it("runs the loader once, on first use, and shares its promise", async () => {
    let calls = 0;
    const load = loadOnce(async () => {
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

describe("adapters/card-render/rich-card mermaid diagnostics", () => {
  const BROKEN = "flowchart TD\n  A[x] --> B{\n";
  const doc = `# Plan\n\n\`\`\`mermaid\nflowchart TD\n  A --> B\n\`\`\`\n\n\`\`\`mermaid\n${BROKEN}\`\`\`\n\n\`\`\`mermaid\nnope\n\`\`\`\n`;

  const fence = (code: string) => `\`\`\`mermaid\n${code}\`\`\`\n`;

  it("leaves other diagrams, comments, styles, quoted labels and compound shapes alone", () => {
    for (const text of ["", "%% graph LR", "not graph TD\nA[x()]", "classDiagram\nclass A[x()]"]) {
      expect(repairMermaidLabels(text)).toBeNull();
    }
    const source = `  %% A[comment()]
  flowchart LR
  subgraph S [Host (Linux)]
    A["quoted()"] --> B[style (new)]
    B --> C[plain]
    C[(db)] --> D[[call()]]
    D --> E{{keep()}}
    subgraph "group [leave()]"
    end
    style S fill:rgb(0,0,0)
    click A "https://example.org/[x()]"
  end`;
    expect(repairMermaidLabels(source)?.code).toBe(
      source.replace("[Host (Linux)]", '["Host (Linux)"]').replace("[style (new)]", '["style (new)"]'),
    );
  });

  it("joins only more deeply indented message text and preserves statement boundaries", () => {
    const source = `sequenceDiagram
  %% A->>B: words; more
  participant B as Example; participant A
    stray text after a declaration
  A ->>+ B : retry; on error end early;
    Note right of B: more; data
    plain text
  B -->>- A : response; A->B: go; end
less indented`;
    expect(repairMermaidLabels(source)?.code).toBe(source.replace("retry;", "retry#59;").replace("more;", "more#59;"));
  });

  it("quotes flowchart labels and reports the original source and position on write", async () => {
    const code = 'flowchart LR\n  A[locals() & "quotes"] -->|_client()| B{ready (v1)?}\n  B --> C[(db)]\n';
    const content = fence(code);
    const html = await renderMarkdownCard(content, MAIN);
    expect(html).toContain('class="pele pele-flowchart"');
    expect(html).toContain(">locals() &amp; &quot;quotes&quot;</text>");
    expect(html).toContain(">_client()</text>");
    expect(html).toContain(">ready (v1)?</text>");
    expect(html).toContain(">db</text>");
    const view = cardWriteView(makeCard("plan", { kind: "md" }));
    expect((await withCardDiagnostics(view, { kind: "md", content })).diagnostics).toEqual([
      {
        kind: "mermaid",
        repaired: true,
        line: 2,
        column: 11,
        source: code,
        message: "Rendered after quoting flowchart labels.",
      },
    ]);
  });

  it("keeps wrapped sequence messages, semicolons, entities and following statements distinct", async () => {
    const code = `sequenceDiagram
  A->>B: BEGIN; write row; COMMIT
  Note over B: parse; validate
  B-->>A: status from the server
      done; ok
  A->>B: hi#59; there; B->>A: yo
`;
    const html = await renderMarkdownCard(fence(code), MAIN);
    expect(html).toContain(">BEGIN; write row; COMMIT</text>");
    expect(html).toContain(">parse; validate</text>");
    expect(html).toContain(">status from the server</tspan>");
    expect(html).toContain(">done; ok</tspan>");
    expect(html).toContain(">hi; there</text>");
    expect(html).toContain(">yo</text>");
    expect(await mermaidDiagnostics(fence(code))).toMatchObject([
      { repaired: true, source: code, message: "Rendered after escaping sequence message or note text." },
    ]);
  });

  it("only retries changed, rejected labels once and keeps the first error if the retry fails", async () => {
    const pele = await import("pele");
    const wordsHtml = await import("@pierre/words/html");
    const limited = "flowchart LR\n  A[run()]\n";
    const attempts: unknown[] = [];
    const render: typeof pele.render = (source, options) => {
      attempts.push(source);
      return pele.render(source, source === limited ? { limit: 1 } : options);
    };
    const valid = 'flowchart LR\n  A["ready (v1)"] --> B\n';
    const broken = "graph TD\n  A[test()] --> B{\n";
    const markdown = [valid, BROKEN, broken, limited].map(fence).join("\n");
    const problems = await mermaidDiagnostics(markdown, async () => ({ wordsHtml, pele: { ...pele, render } }));
    expect(attempts).toEqual([valid, BROKEN, broken, 'graph TD\n  A["test()"] --> B{\n', limited]);
    expect(problems[2]?.message).toContain("longer than the limit");
    expect(problems[1]).toEqual({
      kind: "mermaid",
      line: 2,
      column: 9,
      source: broken,
      message: expect.stringContaining("  A[test()] --> B{"),
    });
    const html = await renderMarkdownCard(fence(broken), MAIN);
    expect(html).toContain("did not render · line 2, column 9");
    expect(html).toContain("<code>graph TD\n  A[test()] --&gt; B{\n</code>");
  });

  it("lists every fence Pele rejects with its position, message, and source", async () => {
    expect(await mermaidDiagnostics(doc)).toEqual([
      {
        kind: "mermaid",
        line: 2,
        column: 14,
        message: expect.stringMatching(/^Parse error on line 2:\n {2}A\[x\] --> B\{\n-+\^\nExpecting /),
        source: BROKEN,
      },
      {
        kind: "mermaid",
        line: 0,
        column: 0,
        message: "No diagram type detected for the given text.",
        source: "nope\n",
      },
    ]);
    expect(await mermaidDiagnostics("# clean\n\n```mermaid\nflowchart TD\n  A --> B\n```\n")).toEqual([]);
  });

  it("caps the echoed source and describes errors Pele did not raise", async () => {
    const long = `${"x".repeat(300)}\n`;
    expect((await mermaidDiagnostics(`\`\`\`mermaid\n${long}\`\`\`\n`))[0]?.source).toBe("x".repeat(240));
    expect(mermaidProblem(new TypeError("boom"), "graph")).toEqual({
      kind: "mermaid",
      line: 0,
      column: 0,
      message: "boom",
      source: "graph",
    });
    expect(mermaidProblem("plain", "graph").message).toBe("plain");
  });

  it("adds diagnostics to Markdown write views only when a fence failed", async () => {
    const view = cardWriteView(makeCard("plan", { kind: "md" }));
    expect(await withCardDiagnostics(view, { kind: "md", content: doc })).toEqual({
      ...view,
      diagnostics: await mermaidDiagnostics(doc),
    });
    expect(await withCardDiagnostics(view, { kind: "md", content: "# fine" })).toBe(view);
    expect(await withCardDiagnostics(view, { kind: "html", content: doc })).toBe(view);
  });

  it("fast-skips loading the Markdown stack when no mermaid fence is present", async () => {
    for (const withFence of [
      "```mermaid\nflowchart TD\nA-->B\n```",
      "```  mermaid\nflowchart TD\nA-->B\n```",
      "````MERMAID\nflowchart TD\nA-->B\n````",
      "~~~mermaid\nflowchart TD\nA-->B\n~~~",
    ]) {
      expect(hasMermaidFence(withFence), withFence).toBe(true);
    }
    for (const plain of [
      "# Plain heading",
      "Mentions mermaid in prose.",
      "```ts\nconst mermaid = 1;\n```",
      "```mermaidish\n```",
    ]) {
      expect(hasMermaidFence(plain), plain).toBe(false);
    }
    let loaded = false;
    const guard = async () => {
      loaded = true;
      throw new Error("should not load markdown stack");
    };
    expect(await mermaidDiagnostics("# Plain\n\nNo mermaid fence here.\n", guard)).toEqual([]);
    expect(loaded).toBe(false);
  });
});
