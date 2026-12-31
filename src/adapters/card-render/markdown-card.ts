import type { MermaidPlugin } from "@pierre/words/html";
import { Option, Schema } from "effect";
import type { CardKind } from "../../domain/card-meta.ts";
import type { CardDiagnostic, CardWriteView } from "../../domain/views.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import { repairMermaidLabels } from "./mermaid-labels.ts";
import { loadOnce, loadHighlights, highlightThemes } from "./card-toolbar.ts";
import { CARD_FONT } from "./rich-card-css.ts";

const loadMarkdownStack = loadOnce(async () => {
  const [highlights, wordsHighlights, wordsHtml, pele] = await Promise.all([
    loadHighlights(),
    import("@pierre/words/highlights"),
    import("@pierre/words/html"),
    import("pele"),
  ]);
  return { highlights, wordsHighlights, wordsHtml, pele };
});

const SAFE_IMAGE_RE = /^(?:https:\/\/|\/a\/)/i;

const imageUrl = (url: string, mainOrigin: string): string | null => {
  if (!SAFE_IMAGE_RE.test(url)) return null;
  return url.startsWith("/a/") ? `${mainOrigin}${url}` : url;
};

type MarkdownStack = Awaited<ReturnType<typeof loadMarkdownStack>>;

const MAX_DIAGNOSTIC_SOURCE = 240;

const PelePosition = Schema.decodeUnknownOption(Schema.Struct({ line: Schema.Number, column: Schema.Number }));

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

const mermaidErrorHtml = (problem: CardDiagnostic, code: string): string =>
  `<div data-markdown="mermaid-error" class="desk-mermaid-error" role="note">` +
  `<p class="desk-mermaid-error__title">Mermaid diagram did not render${placeOf(problem)}</p>` +
  `<pre class="desk-mermaid-error__message">${escapeHtml(problem.message)}</pre>` +
  `<pre class="desk-mermaid-error__source"><code>${escapeHtml(code)}</code></pre></div>`;

const mermaidPlugin = (pele: MarkdownStack["pele"]): MermaidPlugin => ({
  render: ({ code }) => {
    const outcome = drawMermaid(pele, code);
    return "svg" in outcome
      ? `<div data-markdown="mermaid">${outcome.svg}</div>`
      : mermaidErrorHtml(outcome.problem, code);
  },
});

const markdownRenderer = ({ highlights, wordsHighlights, wordsHtml, pele }: MarkdownStack, mainOrigin: string) =>
  wordsHtml.createHtmlRenderer({
    controls: false,
    math: true,
    lineNumbers: false,
    idPrefix: "desk-md-",
    plugins: {
      code: wordsHighlights.createHighlightsPlugin(highlightThemes(highlights)),
      mermaid: mermaidPlugin(pele),
    },
    urlTransform: (url, key) => (key === "src" ? imageUrl(url, mainOrigin) : url),
  });

export const renderMarkdownCard = async (markdown: string, mainOrigin: string): Promise<string> =>
  `<article class="desk-md">${markdownRenderer(await loadMarkdownStack(), mainOrigin).render(markdown, false).html}</article>`;

const MERMAID_FENCE_RE = /(?:```|~~~)[ \t]*mermaid\b/i;

export const hasMermaidFence = (markdown: string): boolean => MERMAID_FENCE_RE.test(markdown);

type MermaidStack = Pick<MarkdownStack, "wordsHtml" | "pele">;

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

export const withCardDiagnostics = async (
  view: CardWriteView,
  card: { readonly kind: CardKind; readonly content: string },
): Promise<CardWriteView> => {
  const diagnostics = card.kind === "md" ? await mermaidDiagnostics(card.content) : [];
  return diagnostics.length === 0 ? view : { ...view, diagnostics };
};
