import { pierreDark, pierreLight } from "@pierre/highlights";
import { preloadPatchFile } from "@pierre/diffs/ssr";
import { createHighlightsPlugin } from "@pierre/words/highlights";
import { createHtmlRenderer, type MermaidPlugin } from "@pierre/words/html";
import { PeleError, render as renderMermaid } from "pele";
import type { CardKind } from "../../domain/board.ts";
import type { CardDiagnostic, CardWriteView } from "../../domain/views.ts";
import { escapeHtml } from "../../domain/views.ts";

/** Card typography: prose, inline code, fenced code, diagrams, and diff lines all share one sans stack. */
export const CARD_FONT = '"Instrument Sans", "Geist", system-ui, sans-serif';

export const CARD_FONT_LINK =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600&amp;display=swap">';

/**
 * `@pierre/highlights` token colors as `--hls-light` / `--hls-dark` per span; CSS picks one with `light-dark()`,
 * so the live `desk:palette` swap (which flips `color-scheme`) recolors code without a re-render.
 */
const HIGHLIGHT_THEMES = { themes: { light: pierreLight, dark: pierreDark }, defaultColor: false } as const;

const SAFE_IMAGE_RE = /^(?:https:\/\/|\/a\/)/i;

/** Images load only over `https://` or from Draugh's own `/a/:id` assets on the main origin. */
const imageUrl = (url: string, mainOrigin: string): string | null => {
  if (!SAFE_IMAGE_RE.test(url)) return null;
  return url.startsWith("/a/") ? `${mainOrigin}${url}` : url;
};

/** Longest fence echoed back in a `CardDiagnostic.source`. */
const MAX_DIAGNOSTIC_SOURCE = 240;

/** Where and why Pele rejected a fence; errors that are not `PeleError`s cannot be placed, so sit at line 0. */
export const mermaidProblem = (error: unknown, source: string): CardDiagnostic => ({
  kind: "mermaid",
  line: error instanceof PeleError ? error.line : 0,
  column: error instanceof PeleError ? error.column : 0,
  message: error instanceof Error ? error.message : String(error),
  source: source.slice(0, MAX_DIAGNOSTIC_SOURCE),
});

type MermaidOutcome = { readonly svg: string } | { readonly problem: CardDiagnostic };

const drawMermaid = (code: string): MermaidOutcome => {
  try {
    return { svg: renderMermaid(code, { fontFamily: CARD_FONT }).svg };
  } catch (error) {
    return { problem: mermaidProblem(error, code) };
  }
};

const placeOf = ({ line, column }: CardDiagnostic): string => (line === 0 ? "" : ` · line ${line}, column ${column}`);

/** A fence Pele cannot draw: the parse error and the fence's own source, in place of the diagram. */
const mermaidErrorHtml = (problem: CardDiagnostic, code: string): string =>
  `<div data-markdown="mermaid-error" class="desk-mermaid-error" role="note">` +
  `<p class="desk-mermaid-error__title">Mermaid diagram did not render${placeOf(problem)}</p>` +
  `<pre class="desk-mermaid-error__message">${escapeHtml(problem.message)}</pre>` +
  `<pre class="desk-mermaid-error__source"><code>${escapeHtml(code)}</code></pre></div>`;

/** Pele SVG for each ```` ```mermaid ```` fence; a fence Pele rejects shows its error and source inline. */
const mermaidPlugin: MermaidPlugin = {
  render: ({ code }) => {
    const outcome = drawMermaid(code);
    return "svg" in outcome
      ? `<div data-markdown="mermaid">${outcome.svg}</div>`
      : mermaidErrorHtml(outcome.problem, code);
  },
};

const markdownRenderer = (mainOrigin: string) =>
  createHtmlRenderer({
    controls: false,
    lineNumbers: false,
    idPrefix: "desk-md-",
    plugins: { code: createHighlightsPlugin(HIGHLIGHT_THEMES), mermaid: mermaidPlugin },
    urlTransform: (url, key) => (key === "src" ? imageUrl(url, mainOrigin) : url),
  });

/**
 * GFM Markdown card body via `@pierre/words`: raw HTML is dropped, unsafe link schemes are rejected, fenced
 * code is tokenized by `@pierre/highlights`, and ```` ```mermaid ```` fences become Pele SVG (an invalid
 * diagram shows its parse error and source instead). A complete render releases its live highlighter itself.
 */
export const renderMarkdownCard = (markdown: string, mainOrigin: string): string =>
  `<article class="desk-md">${markdownRenderer(mainOrigin).render(markdown, false).html}</article>`;

/** Every distinct ```` ```mermaid ```` fence in `markdown` that Pele cannot draw, in document order. */
export const mermaidDiagnostics = (markdown: string): ReadonlyArray<CardDiagnostic> => {
  const problems: CardDiagnostic[] = [];
  const collect: MermaidPlugin = {
    render: ({ code }) => {
      const outcome = drawMermaid(code);
      if ("problem" in outcome) problems.push(outcome.problem);
      return null;
    },
  };
  createHtmlRenderer({ plugins: { mermaid: collect } }).render(markdown, false);
  return problems;
};

/**
 * Adds non-blocking `diagnostics` to a Markdown card's write view when a fence failed to render; the write has
 * already landed, and every other kind (or a clean card) returns `view` untouched.
 */
export const withCardDiagnostics = (
  view: CardWriteView,
  card: { readonly kind: CardKind; readonly content: string },
): CardWriteView => {
  const diagnostics = card.kind === "md" ? mermaidDiagnostics(card.content) : [];
  return diagnostics.length === 0 ? view : { ...view, diagnostics };
};

const DIFF_OPTIONS = {
  preferredHighlighter: "highlights",
  theme: { light: "pierre-light", dark: "pierre-dark" },
  diffStyle: "unified",
  overflow: "wrap",
  hunkSeparators: "line-info-basic",
} as const;

/** One declarative shadow root per file, the shape `@pierre/diffs` hydrates; no script is needed to show it. */
const diffFile = (html: string): string =>
  `<diffs-container class="desk-diff__file"><template shadowrootmode="open">${html}</template></diffs-container>`;

const plainDiff = (patch: string): string => `<pre class="desk-text desk-diff__raw">${escapeHtml(patch)}</pre>`;

/**
 * Unified diff card body via `@pierre/diffs` server rendering with the `@pierre/highlights` backend. A body
 * that parses to no files, or fails to render, shows as escaped text.
 */
export const renderDiffCard = async (patch: string): Promise<string> => {
  const files = await preloadPatchFile({ patch, options: DIFF_OPTIONS }).catch(() => []);
  const body = files.length === 0 ? plainDiff(patch) : files.map((file) => diffFile(file.prerenderedHTML)).join("");
  return `<section class="desk-diff">${body}</section>`;
};

/**
 * Pele draws edge labels after the edges as `<g class="pele-edge-label"><rect/><text/></g>`, but the pill's
 * fill is `--pele-bg` (transparent on cards), so strokes cut through the words. A solid ground pill plus a
 * ground-colored text halo knocks the arrow out behind every label.
 */
const PELE_EDGE_LABEL_CSS =
  ".pele-edge-label rect{fill:var(--desk-ground)}.pele-edge-label text{paint-order:stroke;stroke:var(--desk-ground);stroke-width:6px;stroke-linejoin:round}";

/** Editorial Markdown and diff styling on the live `--desk-*` palette roles. */
export const RICH_CARD_CSS = `
:root{--desk-font:${CARD_FONT};--pele-bg:transparent;--pele-fg:var(--desk-ink);--pele-muted:var(--desk-soft);--pele-line:var(--desk-soft);--pele-surface:var(--desk-surface);--pele-surface-alt:color-mix(in srgb,var(--desk-rule) 55%,var(--desk-surface));--pele-border:var(--desk-rule);--pele-accent:var(--desk-accent);--pele-font:var(--desk-font);--pele-font-mono:var(--desk-font);--pele-radius:6px}
body{font-family:var(--desk-font)}
.desk-md{box-sizing:border-box;max-width:72ch;margin:0 auto;padding:28px 32px 36px;font:400 15px/1.65 var(--desk-font);color:var(--desk-ink);font-kerning:normal;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
.desk-md>:first-child{margin-top:0}
.desk-md>:last-child{margin-bottom:0}
.desk-md :is(h1,h2,h3,h4,h5,h6){font-family:var(--desk-font);font-weight:600;color:var(--desk-ink);letter-spacing:-0.012em;line-height:1.2;margin:1.6em 0 0.5em;text-wrap:balance}
.desk-md h1{font-size:30px;letter-spacing:-0.022em;margin-top:0.4em}
.desk-md h2{font-size:22px;padding-bottom:6px;border-bottom:1px solid var(--desk-rule)}
.desk-md h3{font-size:18px}
.desk-md :is(h4,h5,h6){font-size:15px;color:var(--desk-soft)}
.desk-md p{margin:0 0 1em;text-wrap:pretty}
.desk-md a{color:var(--desk-accent);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px;text-decoration-color:color-mix(in srgb,var(--desk-accent) 45%,transparent)}
.desk-md a:hover{text-decoration-color:currentColor}
.desk-md strong{font-weight:600}
.desk-md :is(ul,ol){margin:0 0 1em;padding-left:1.4em}
.desk-md li{margin:0.25em 0}
.desk-md li::marker{color:var(--desk-soft)}
.desk-md li:has(>input[type=checkbox]){list-style:none;margin-left:-1.4em}
.desk-md input[type=checkbox]{appearance:none;width:14px;height:14px;margin:0 8px 0 0;vertical-align:-2px;border:1px solid var(--desk-rule);border-radius:3px;background:var(--desk-surface)}
.desk-md input[type=checkbox]:checked{background:var(--desk-accent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cpath d='M3.5 7.2l2.3 2.3 4.7-4.9' fill='none' stroke='white' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/12px no-repeat;border-color:var(--desk-accent)}
.desk-md blockquote{margin:0 0 1em;padding:2px 0 2px 16px;border-left:2px solid var(--desk-accent);color:var(--desk-soft)}
.desk-md blockquote>:last-child{margin-bottom:0}
.desk-md hr{height:0;margin:2em 0;border:0;border-top:1px solid var(--desk-rule)}
.desk-md img{display:block;max-width:100%;height:auto;margin:0.5em 0;border-radius:6px;border:1px solid var(--desk-rule)}
.desk-md table{width:100%;margin:0 0 1.2em;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
.desk-md :is(th,td){padding:8px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--desk-rule)}
.desk-md th{font-weight:600;color:var(--desk-soft);font-size:12.5px;letter-spacing:0.02em;border-bottom-color:color-mix(in srgb,var(--desk-ink) 22%,var(--desk-rule))}
.desk-md tbody tr:last-child td{border-bottom:0}
.desk-md code{font-family:var(--desk-font);font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1}
.desk-md :not(pre)>code{padding:0.1em 0.38em;font-size:0.92em;border:1px solid var(--desk-rule);border-radius:4px;background:color-mix(in srgb,var(--desk-surface) 70%,var(--desk-rule))}
.desk-md [data-markdown=code-block]{margin:0 0 1.2em;border:1px solid var(--desk-rule);border-radius:8px;background:color-mix(in srgb,var(--desk-surface) 82%,var(--desk-rule));overflow:hidden}
.desk-md [data-markdown=code-header]{display:flex;justify-content:space-between;padding:6px 14px;font:500 11.5px/1.4 var(--desk-font);letter-spacing:0.04em;text-transform:lowercase;color:var(--desk-soft);border-bottom:1px solid var(--desk-rule)}
.desk-md pre{margin:0;padding:14px 16px;overflow-x:auto;font:400 13.5px/1.6 var(--desk-font);font-variant-numeric:tabular-nums;tab-size:2}
.desk-md pre code{display:block;padding:0;border:0;background:none;font:inherit;white-space:pre}
.desk-md pre code span[style]{color:light-dark(var(--hls-light,inherit),var(--hls-dark,inherit))}
.desk-md [data-markdown=mermaid]{display:flex;justify-content:center;padding:20px 16px;background:var(--desk-ground)}
.desk-md [data-markdown=mermaid] svg{display:block;min-width:0;max-width:100%;height:auto}
${PELE_EDGE_LABEL_CSS}
.desk-md [data-language=mermaid]:has(>:is([data-markdown=mermaid],[data-markdown=mermaid-error])) [data-markdown=code-header]{display:none}
.desk-mermaid-error{display:grid;gap:8px;padding:14px 16px;border-left:2px solid var(--desk-mark);background:color-mix(in srgb,var(--desk-mark) 6%,var(--desk-surface))}
.desk-mermaid-error__title{margin:0;font:500 13px/1.4 var(--desk-font);color:var(--desk-ink)}
.desk-md .desk-mermaid-error pre{padding:0;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere}
.desk-mermaid-error__message{color:var(--desk-soft)}
.desk-diff{box-sizing:border-box;display:grid;gap:12px;padding:16px}
.desk-diff__file{display:block;color-scheme:inherit;border:1px solid var(--desk-rule);border-radius:8px;overflow:hidden;--diffs-font-family:var(--desk-font);--diffs-header-font-family:var(--desk-font);--diffs-font-size:13px;--diffs-line-height:21px;--diffs-font-features:"tnum" 1;--diffs-light-bg:var(--desk-surface);--diffs-dark-bg:var(--desk-surface);--diffs-light:var(--desk-ink);--diffs-dark:var(--desk-ink);--diffs-light-addition-color:#2f8f5b;--diffs-dark-addition-color:#5fc48d;--diffs-light-deletion-color:#c2415a;--diffs-dark-deletion-color:#ef7f94;--diffs-light-modified-color:var(--desk-accent);--diffs-dark-modified-color:var(--desk-accent)}
.desk-diff__raw{margin:0;padding:14px 16px;font:400 13px/1.6 var(--desk-font);white-space:pre-wrap;border:1px solid var(--desk-rule);border-radius:8px;background:var(--desk-surface)}
`;
