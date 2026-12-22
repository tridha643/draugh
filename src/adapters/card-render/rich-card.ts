import type { ThemedToken } from "@pierre/highlights";
import type { MermaidPlugin } from "@pierre/words/html";
import { Option, Schema } from "effect";
import type { CardKind, CardMeta, DiffLayout } from "../../domain/board.ts";
import type { CardDiagnostic, CardWriteView } from "../../domain/views.ts";
import { escapeHtml } from "../../domain/views.ts";
import { repairMermaidLabels } from "./mermaid-labels.ts";

/** Runs `load` on first call and hands every later caller the same promise. */
export const loadOnce = <A>(load: () => Promise<A>): (() => Promise<A>) => {
  let pending: Promise<A> | null = null;
  return () => {
    pending ??= load();
    return pending;
  };
};

/** `@pierre/highlights` loads on the first `md`, `code`, or `terminal` card render. */
const loadHighlights = loadOnce(() => import("@pierre/highlights"));

/**
 * The Markdown stack (`@pierre/words`, `@pierre/highlights`, Pele) loads on the first `md` card render, so a
 * board that only serves HTML, image, and X-post cards never pays its boot memory or startup time.
 */
const loadMarkdownStack = loadOnce(async () => {
  const [highlights, wordsHighlights, wordsHtml, pele] = await Promise.all([
    loadHighlights(),
    import("@pierre/words/highlights"),
    import("@pierre/words/html"),
    import("pele"),
  ]);
  return { highlights, wordsHighlights, wordsHtml, pele };
});

/** `@pierre/diffs` server rendering loads on the first `diff` card render. */
const loadDiffStack = loadOnce(() => import("@pierre/diffs/ssr"));

/** Card typography: prose, inline code, fenced code, diagrams, and diff lines all share one sans stack. */
export const CARD_FONT = '"Instrument Sans", "Geist", system-ui, sans-serif';

export const CARD_FONT_LINK =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600&amp;display=swap">';

const SAFE_IMAGE_RE = /^(?:https:\/\/|\/a\/)/i;

/** Images load only over `https://` or from Draugh's own `/a/:id` assets on the main origin. */
const imageUrl = (url: string, mainOrigin: string): string | null => {
  if (!SAFE_IMAGE_RE.test(url)) return null;
  return url.startsWith("/a/") ? `${mainOrigin}${url}` : url;
};

type MarkdownStack = Awaited<ReturnType<typeof loadMarkdownStack>>;
type HighlightsModule = Awaited<ReturnType<typeof loadHighlights>>;
type DiffStack = Awaited<ReturnType<typeof loadDiffStack>>;

/** Longest fence echoed back in a `CardDiagnostic.source`. */
const MAX_DIAGNOSTIC_SOURCE = 240;

const PelePosition = Schema.decodeUnknownOption(Schema.Struct({ line: Schema.Number, column: Schema.Number }));

/** Where and why Pele rejected a fence; errors without line/column sit at line 0. */
export const mermaidProblem = (error: unknown, source: string): CardDiagnostic => {
  const pos = Option.getOrUndefined(PelePosition(error));
  return {
    kind: "mermaid",
    line: pos?.line ?? 0,
    column: pos?.column ?? 0,
    message: error instanceof Error ? error.message : String(error),
    source: source.slice(0, MAX_DIAGNOSTIC_SOURCE),
  };
};

type MermaidOutcome =
  | { readonly svg: string; readonly problem?: CardDiagnostic }
  | { readonly problem: CardDiagnostic };

const drawMermaid = (pele: MarkdownStack["pele"], code: string): MermaidOutcome => {
  const draw = (source: string) => pele.render(source, { fontFamily: CARD_FONT }).svg;
  try {
    return { svg: draw(code) };
  } catch (error) {
    const problem = mermaidProblem(error, code);
    if (!(error instanceof pele.PeleError) || error.code !== "syntax") return { problem };
    const repair = repairMermaidLabels(code);
    if (!repair || repair.code === code) return { problem };
    try {
      return { svg: draw(repair.code), problem: { ...problem, repaired: true, message: repair.message } };
    } catch {
      return { problem };
    }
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
const mermaidPlugin = (pele: MarkdownStack["pele"]): MermaidPlugin => ({
  render: ({ code }) => {
    const outcome = drawMermaid(pele, code);
    return "svg" in outcome
      ? `<div data-markdown="mermaid">${outcome.svg}</div>`
      : mermaidErrorHtml(outcome.problem, code);
  },
});

const highlightThemes = (highlights: HighlightsModule) =>
  ({ themes: { light: highlights.pierreLight, dark: highlights.pierreDark }, defaultColor: false }) as const;

/**
 * `@pierre/highlights` token colors as `--hls-light` / `--hls-dark` per span; CSS picks one with `light-dark()`,
 * so the live `desk:palette` swap (which flips `color-scheme`) recolors code without a re-render.
 */
const markdownRenderer = ({ highlights, wordsHighlights, wordsHtml, pele }: MarkdownStack, mainOrigin: string) =>
  wordsHtml.createHtmlRenderer({
    controls: false,
    lineNumbers: false,
    idPrefix: "desk-md-",
    plugins: {
      code: wordsHighlights.createHighlightsPlugin(highlightThemes(highlights)),
      mermaid: mermaidPlugin(pele),
    },
    urlTransform: (url, key) => (key === "src" ? imageUrl(url, mainOrigin) : url),
  });

/**
 * GFM Markdown card body via `@pierre/words`: raw HTML is dropped, unsafe link schemes are rejected, fenced
 * code is tokenized by `@pierre/highlights`, and ```` ```mermaid ```` fences become Pele SVG (an invalid
 * diagram shows its parse error and source instead). A complete render releases its live highlighter itself.
 */
export const renderMarkdownCard = async (markdown: string, mainOrigin: string): Promise<string> =>
  `<article class="desk-md">${markdownRenderer(await loadMarkdownStack(), mainOrigin).render(markdown, false).html}</article>`;

const MERMAID_FENCE_RE = /(?:```|~~~)[ \t]*mermaid\b/i;

/** Fast pre-check for fenced mermaid blocks so plain Markdown writes skip loading the Markdown + Pele stack. */
export const hasMermaidFence = (markdown: string): boolean => MERMAID_FENCE_RE.test(markdown);

type MermaidStack = Pick<MarkdownStack, "wordsHtml" | "pele">;

/** Every distinct ```` ```mermaid ```` fence in `markdown` that needed repair or failed, in document order. */
export const mermaidDiagnostics = async (
  markdown: string,
  loadStack: () => Promise<MermaidStack> = loadMarkdownStack,
): Promise<ReadonlyArray<CardDiagnostic>> => {
  if (!hasMermaidFence(markdown)) return [];
  const { wordsHtml, pele } = await loadStack();
  const problems: CardDiagnostic[] = [];
  const collect: MermaidPlugin = {
    render: ({ code }) => {
      const outcome = drawMermaid(pele, code);
      if ("problem" in outcome) problems.push(outcome.problem);
      return null;
    },
  };
  wordsHtml.createHtmlRenderer({ plugins: { mermaid: collect } }).render(markdown, false);
  return problems;
};

/**
 * Adds non-blocking `diagnostics` to a Markdown card's write view when a fence needed repair or failed; the write has
 * already landed, and every other kind (or a clean card) returns `view` untouched.
 */
export const withCardDiagnostics = async (
  view: CardWriteView,
  card: { readonly kind: CardKind; readonly content: string },
): Promise<CardWriteView> => {
  const diagnostics = card.kind === "md" ? await mermaidDiagnostics(card.content) : [];
  return diagnostics.length === 0 ? view : { ...view, diagnostics };
};

const diffOptions = (layout: DiffLayout) =>
  ({
    preferredHighlighter: "highlights",
    theme: { light: "pierre-light", dark: "pierre-dark" },
    diffStyle: layout,
    overflow: "wrap",
    hunkSeparators: "line-info-basic",
  }) as const;

type DiffOptions = ReturnType<typeof diffOptions>;

/** One declarative shadow root per file, the shape `@pierre/diffs` hydrates; no script is needed to show it. */
const diffFile = (html: string): string =>
  `<diffs-container class="desk-diff__file"><template shadowrootmode="open">${html}</template></diffs-container>`;

const plainDiff = (patch: string): string => `<pre class="desk-text desk-diff__raw">${escapeHtml(patch)}</pre>`;

const DiffFile = Schema.Struct({
  filename: Schema.String,
  before: Schema.String,
  after: Schema.String,
  language: Schema.optionalKey(Schema.String),
});
type DiffFile = typeof DiffFile.Type;

/** Structured diff input: `{ files: [{ filename, before, after, language? }] }` instead of a unified patch. */
const decodeDiffFiles = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ files: Schema.Array(DiffFile) })),
);

const fileContents = (file: DiffFile, contents: string) =>
  file.language === undefined
    ? { name: file.filename, contents }
    : { name: file.filename, contents, lang: file.language };

const beforeAfterHtml = (stack: DiffStack, file: DiffFile, options: DiffOptions): Promise<string> =>
  stack
    .preloadMultiFileDiff({
      oldFile: fileContents(file, file.before),
      newFile: fileContents(file, file.after),
      options,
    })
    .then((result) => result.prerenderedHTML);

const patchHtml = (stack: DiffStack, patch: string, options: DiffOptions): Promise<ReadonlyArray<string>> =>
  stack.preloadPatchFile({ patch, options }).then((files) => files.map((file) => file.prerenderedHTML));

const diffHtml = (stack: DiffStack, content: string, options: DiffOptions): Promise<ReadonlyArray<string>> =>
  Option.match(decodeDiffFiles(content), {
    onNone: () => patchHtml(stack, content, options),
    onSome: ({ files }) => Promise.all(files.map((file) => beforeAfterHtml(stack, file, options))),
  });

/**
 * Diff card body via `@pierre/diffs` server rendering with the `@pierre/highlights` backend: a unified or git
 * patch, or structured `{ files: [{ filename, before, after, language? }] }`, in the `unified` or `split`
 * layout. A body that renders to no files, or fails to render, shows as escaped text.
 */
export const renderDiffCard = async (content: string, layout: DiffLayout = "unified"): Promise<string> => {
  const stack = await loadDiffStack();
  const files = await diffHtml(stack, content, diffOptions(layout)).catch(() => []);
  const body = files.length === 0 ? plainDiff(content) : files.map(diffFile).join("");
  return `<section class="desk-diff" data-layout="${layout}">${body}</section>`;
};

const tokenStyle = (token: ThemedToken): string =>
  Object.entries(token.htmlStyle ?? {})
    .map(([name, value]) => `${name}:${value}`)
    .join(";");

/** One highlighted line: token text escaped, token colors as inline styles from `@pierre/highlights`. */
const tokenLine = (tokens: ReadonlyArray<ThemedToken>): string =>
  tokens.map((token) => `<span style="${escapeHtml(tokenStyle(token))}">${escapeHtml(token.content)}</span>`).join("");

/** Text as lines: CRLF folded to LF and one trailing newline dropped, so a file ending in `\n` has no blank row. */
const textLines = (text: string): string => text.replace(/\r\n/g, "\n").replace(/\n$/, "");

const FILE_EXT_RE = /\.([a-z0-9+#_-]+)$/i;

/** `meta.language`, else the filename extension, when `@pierre/highlights` knows it; `null` renders plain text. */
const extensionOf = (filename: string | undefined): string | undefined =>
  filename === undefined ? undefined : FILE_EXT_RE.exec(filename)?.[1];

const pickCodeLanguage = (highlights: HighlightsModule, meta: CardMeta | undefined): string | null => {
  const lang = (meta?.language ?? extensionOf(meta?.filename))?.toLowerCase();
  return lang !== undefined && highlights.isSupportedLanguage(lang) ? lang : null;
};

export const codeLanguage = async (meta: CardMeta | undefined): Promise<string | null> =>
  pickCodeLanguage(await loadHighlights(), meta);

const codeLineHtml = (highlights: HighlightsModule, code: string, lang: string | null): ReadonlyArray<string> =>
  lang === null
    ? code.split("\n").map(escapeHtml)
    : highlights.codeToTokens(code, { lang, ...highlightThemes(highlights) }).tokens.map(tokenLine);

/** `src/app.ts:12-40`, or `lines 12-40` without a filename. */
const codeRange = (filename: string | undefined, start: number, end: number): string =>
  filename === undefined
    ? `<span class="desk-code__range">lines ${start}-${end}</span>`
    : `<span class="desk-code__file">${escapeHtml(filename)}<span class="desk-code__range">:${start}-${end}</span></span>`;

const scriptJson = (value: string): string => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Copy hands the exact source to the trusted host via `window.desk.copyToClipboard` (the sandbox has no clipboard). */
const copyScript = (code: string): string =>
  `<script>(() => {const code = ${scriptJson(code)};const button = document.querySelector(".desk-code__copy");if (!button) return;button.addEventListener("click", () => {window.desk.copyToClipboard(code);button.textContent = "Copied";setTimeout(() => {button.textContent = "Copy";}, 1500);});})();</script>`;

/**
 * Code card body: a header with filename, `:start-end` range, and language, a Copy button, and
 * `@pierre/highlights` tokens on numbered rows starting at `meta.lineStart`. Token colors carry
 * `--hls-light` / `--hls-dark`, so the live `desk:palette` swap recolors them without a re-render.
 */
export const renderCodeCard = async (content: string, meta: CardMeta | undefined): Promise<string> => {
  const highlights = await loadHighlights();
  const code = textLines(content);
  const lang = pickCodeLanguage(highlights, meta);
  const start = meta?.lineStart ?? 1;
  const lines = codeLineHtml(highlights, code, lang);
  const end = start + lines.length - 1;
  const gutter = String(end).length;
  const rows = lines
    .map(
      (line, i) =>
        `<span class="desk-code__row"><span class="desk-code__num">${start + i}</span><span class="desk-code__text">${line}</span></span>`,
    )
    .join("");
  const badge = lang === null ? "" : `<span class="desk-code__lang">${escapeHtml(lang)}</span>`;
  const head = `<header class="desk-code__head">${codeRange(meta?.filename, start, end)}${badge}<button class="desk-code__copy" type="button">Copy</button></header>`;
  return `<section class="desk-code" style="--desk-code-gutter:${gutter}ch">${head}<pre class="desk-code__body"><code>${rows}</code></pre>${copyScript(code)}</section>`;
};

/**
 * Resolves carriage-return overwrites the way a terminal shows them: within a line, the last non-empty
 * segment after a `\r` wins (progress bars and spinners), and `\r\n` stays a plain newline.
 */
export const resolveCarriageReturns = (text: string): string =>
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.split("\r").findLast((segment) => segment !== "") ?? "")
    .join("\n");

/**
 * Terminal card body: ANSI SGR colors and styles via `@pierre/highlights`' `ansi` language (other escape
 * sequences are dropped), carriage returns resolved, inside always-dark window chrome tinted by the palette
 * accent. `meta.cols` wraps output at that many columns.
 */
export const renderTerminalCard = async (
  content: string,
  meta: CardMeta | undefined,
  title: string,
): Promise<string> => {
  const highlights = await loadHighlights();
  const text = textLines(resolveCarriageReturns(content));
  const lines = highlights
    .codeToTokens(text, { lang: "ansi", themes: { dark: highlights.pierreDark }, defaultColor: "dark" })
    .tokens.map(tokenLine);
  const width = meta?.cols === undefined ? "" : ` style="width:${meta.cols}ch"`;
  const bar = `<header class="desk-term__bar"><span class="desk-term__dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="desk-term__title">${escapeHtml(title)}</span></header>`;
  return `<section class="desk-term">${bar}<div class="desk-term__scroll"><pre class="desk-term__body"${width}>${lines.join("\n")}</pre></div></section>`;
};

type Json = Schema.Json;
type JsonContainer = Schema.JsonArray | Schema.JsonObject;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** Containers nested deeper than this render as one compact JSON leaf, so a hostile body cannot blow the stack. */
const MAX_JSON_DEPTH = 48;
/** Containers shallower than this start expanded. */
const OPEN_JSON_DEPTH = 2;

const isJsonArray = (value: Json): value is Schema.JsonArray => Array.isArray(value);
const isJsonContainer = (value: Json): value is JsonContainer => value !== null && typeof value === "object";
const isJsonString = (value: Json): value is string => typeof value === "string";

const jsonEntries = (value: JsonContainer): ReadonlyArray<readonly [string, Json]> =>
  isJsonArray(value) ? value.map((item, i) => [String(i), item] as const) : Object.entries(value);

const primitiveType = (value: Json): string => {
  if (value === null) return "null";
  if (isJsonString(value)) return "string";
  return value === true || value === false ? "boolean" : "number";
};

const jsonLeaf = (value: Json, type: string): string =>
  `<span class="desk-json__v desk-json__v--${type}">${escapeHtml(JSON.stringify(value))}</span>`;

/** `3 keys`, `1 item`. */
const countLabel = (value: JsonContainer): string => {
  const count = jsonEntries(value).length;
  return `${count} ${isJsonArray(value) ? "item" : "key"}${count === 1 ? "" : "s"}`;
};

const braces = (value: JsonContainer): readonly [string, string] => (isJsonArray(value) ? ["[", "]"] : ["{", "}"]);

const jsonLabel = (key: string, parent: JsonContainer): string => {
  if (isJsonArray(parent)) return `<span class="desk-json__i">${key}</span>`;
  return `<span class="desk-json__k">${escapeHtml(JSON.stringify(key))}</span><span class="desk-json__p">: </span>`;
};

function jsonNode(value: Json, label: string, depth: number): string {
  if (!isJsonContainer(value))
    return `<div class="desk-json__row">${label}${jsonLeaf(value, primitiveType(value))}</div>`;
  if (depth === MAX_JSON_DEPTH) return `<div class="desk-json__row">${label}${jsonLeaf(value, "deep")}</div>`;
  const [open, close] = braces(value);
  const entries = jsonEntries(value);
  if (entries.length === 0)
    return `<div class="desk-json__row">${label}<span class="desk-json__p">${open}${close}</span></div>`;
  const children = entries.map(([key, child]) => jsonNode(child, jsonLabel(key, value), depth + 1)).join("");
  const summary = `<summary>${label}<span class="desk-json__p">${open}</span><span class="desk-json__count">${countLabel(value)}</span><span class="desk-json__p desk-json__shut">${close}</span></summary>`;
  return `<details class="desk-json__node"${depth < OPEN_JSON_DEPTH ? " open" : ""}>${summary}<div class="desk-json__children">${children}</div><span class="desk-json__p">${close}</span></details>`;
}

/** `object · 3 keys`, `array · 1 item`, or the primitive's type. */
const jsonSummary = (value: Json): string =>
  isJsonContainer(value) ? `${isJsonArray(value) ? "array" : "object"} · ${countLabel(value)}` : primitiveType(value);

const JSON_TOGGLE_JS = `(() => {for (const button of document.querySelectorAll("[data-json-toggle]")) {button.addEventListener("click", () => {const open = button.dataset.jsonToggle === "expand";for (const node of document.querySelectorAll("details.desk-json__node")) node.open = open;});}})();`;

const jsonToolbar = (summary: string): string =>
  `<header class="desk-json__bar"><span class="desk-json__summary">${escapeHtml(summary)}</span><span class="desk-json__actions"><button type="button" data-json-toggle="expand">Expand all</button><button type="button" data-json-toggle="collapse">Collapse all</button></span></header>`;

/**
 * JSON card body: a collapsible `<details>` tree (no script needed to expand or collapse a node) with
 * item/key counts, typed value colors on the palette's semantic tokens, and Expand all / Collapse all.
 * A body that is not valid JSON shows a notice above its raw text.
 */
export const renderJsonCard = (content: string): string =>
  Option.match(decodeJson(content), {
    onNone: () =>
      `<section class="desk-json"><p class="desk-json__invalid">Not valid JSON; showing the raw text.</p><pre class="desk-json__raw">${escapeHtml(content)}</pre></section>`,
    onSome: (value) =>
      `<section class="desk-json">${jsonToolbar(jsonSummary(value))}<div class="desk-json__tree">${jsonNode(value, "", 0)}</div><script>${JSON_TOGGLE_JS}</script></section>`,
  });

/**
 * Pele draws edge labels after the edges as `<g class="pele-edge-label"><rect/><text/></g>`, but the pill's
 * fill is `--pele-bg` (transparent on cards), so strokes cut through the words. A solid ground pill plus a
 * ground-colored text halo knocks the arrow out behind every label.
 */
const PELE_EDGE_LABEL_CSS =
  ".pele-edge-label rect{fill:var(--desk-ground)}.pele-edge-label text{paint-order:stroke;stroke:var(--desk-ground);stroke-width:6px;stroke-linejoin:round}";

const MONO = "var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)";

/**
 * Code, terminal, and JSON surfaces. Code colors pick `--hls-light` / `--hls-dark` with `light-dark()`; the
 * terminal stays dark in every palette, its chrome tinted toward the palette accent.
 */
const SURFACE_CSS = `
.desk-code{box-sizing:border-box;overflow:hidden;background:var(--desk-surface)}
.desk-code__head{display:flex;align-items:center;gap:10px;padding:7px 10px 7px 14px;border-bottom:1px solid var(--desk-rule);font:500 12px/1.4 var(--desk-font);color:var(--desk-soft)}
.desk-code__file{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--desk-ink);font-family:${MONO}}
.desk-code__range{color:var(--desk-soft);font-family:${MONO}}
.desk-code__head>.desk-code__range{flex:1}
.desk-code__lang{padding:1px 7px;border:1px solid var(--desk-rule);border-radius:4px;font-size:11px;letter-spacing:0.02em;text-transform:lowercase}
.desk-code__copy{font:500 12px/1.4 var(--desk-font);color:var(--desk-soft);background:transparent;border:1px solid var(--desk-rule);border-radius:5px;padding:2px 10px;cursor:pointer}
.desk-code__copy:hover{color:var(--desk-ink);border-color:var(--desk-soft)}
.desk-code__body{margin:0;padding:12px 0;overflow-x:auto;font:400 13px/20px ${MONO};font-variant-ligatures:none;tab-size:2;color:var(--desk-ink)}
.desk-code__body code{display:block;min-width:max-content;font:inherit}
.desk-code__row{display:grid;grid-template-columns:calc(var(--desk-code-gutter) + 28px) 1fr}
.desk-code__num{padding-right:14px;text-align:right;color:var(--desk-soft);opacity:0.7;user-select:none;-webkit-user-select:none}
.desk-code__text{padding-right:16px;white-space:pre}
.desk-code__text span[style]{color:light-dark(var(--hls-light,inherit),var(--hls-dark,inherit))}
:root:has(.desk-term){--desk-term-bg:color-mix(in srgb,#0b0b0f 92%,var(--desk-accent));--desk-term-bar:color-mix(in srgb,#17171d 86%,var(--desk-accent));color-scheme:dark}
html:has(.desk-term),html:has(.desk-term) body{background:var(--desk-term-bg)}
.desk-term{box-sizing:border-box;overflow:hidden;background:var(--desk-term-bg)}
.desk-term__bar{display:flex;align-items:center;gap:10px;padding:8px 12px;background:var(--desk-term-bar);border-bottom:1px solid #000}
.desk-term__dots{display:inline-flex;gap:6px}
.desk-term__dots i{width:10px;height:10px;border-radius:50%;background:#ff5f56}
.desk-term__dots i:nth-child(2){background:#ffbd2e}
.desk-term__dots i:nth-child(3){background:#27c93f}
.desk-term__title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:500 12px/1.4 ${MONO};color:#a1a1aa}
.desk-term__scroll{overflow-x:auto}
.desk-term__body{box-sizing:content-box;margin:0;padding:12px 14px;font:400 12.5px/19px ${MONO};color:#fafafa;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:8}
.desk-json{box-sizing:border-box;overflow:hidden;background:var(--desk-surface);font:400 13px/20px ${MONO};color:var(--desk-ink)}
.desk-json__bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px 7px 14px;border-bottom:1px solid var(--desk-rule);font:500 12px/1.4 var(--desk-font);color:var(--desk-soft)}
.desk-json__actions{display:inline-flex;gap:6px}
.desk-json__actions button{font:500 12px/1.4 var(--desk-font);color:var(--desk-soft);background:transparent;border:1px solid var(--desk-rule);border-radius:5px;padding:2px 9px;cursor:pointer}
.desk-json__actions button:hover{color:var(--desk-ink);border-color:var(--desk-soft)}
.desk-json__tree{padding:10px 14px 12px;overflow-x:auto}
.desk-json__children{padding-left:18px;margin-left:5px;border-left:1px solid var(--desk-rule)}
.desk-json__row{white-space:nowrap}
.desk-json__node>summary{cursor:pointer;list-style:none;white-space:nowrap}
.desk-json__node>summary::-webkit-details-marker{display:none}
.desk-json__node>summary::before{content:"\\25B8";display:inline-block;width:14px;margin-left:-14px;color:var(--desk-soft)}
.desk-json__node[open]>summary::before{content:"\\25BE"}
.desk-json__node[open]>summary>:is(.desk-json__count,.desk-json__shut){display:none}
.desk-json__row,.desk-json__node>summary,.desk-json__node>.desk-json__p{display:block;padding-left:14px}
.desk-json__count{margin:0 6px;padding:0 6px;border-radius:4px;font:500 11px/18px var(--desk-font);color:var(--desk-soft);background:color-mix(in srgb,var(--desk-rule) 45%,transparent)}
.desk-json__k{color:var(--color-text-info,var(--desk-accent))}
.desk-json__i{margin-right:8px;color:var(--desk-soft);opacity:0.75}
.desk-json__p{color:var(--desk-soft)}
.desk-json__v--string{color:var(--color-text-success,var(--desk-ink))}
.desk-json__v--number{color:var(--color-text-warning,var(--desk-ink))}
.desk-json__v--boolean{color:var(--desk-accent)}
.desk-json__v--null,.desk-json__v--deep{color:var(--desk-soft);font-style:italic}
.desk-json__invalid{margin:0;padding:8px 14px;font:500 12px/1.4 var(--desk-font);color:var(--color-text-danger,var(--desk-mark));border-bottom:1px solid var(--desk-rule)}
.desk-json__raw{margin:0;padding:12px 14px;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
`;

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
${SURFACE_CSS}`;
