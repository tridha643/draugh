import type { ThemedToken } from "@pierre/highlights";
import type { CardMeta } from "../../domain/card-meta.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import { type HighlightsModule, highlightThemes, loadHighlights, copyScript } from "./card-toolbar.ts";

const tokenStyle = (token: ThemedToken): string =>
  Object.entries(token.htmlStyle ?? {})
    .map(([name, value]) => `${name}:${value}`)
    .join(";");

const tokenLine = (tokens: ReadonlyArray<ThemedToken>): string =>
  tokens.map((token) => `<span style="${escapeHtml(tokenStyle(token))}">${escapeHtml(token.content)}</span>`).join("");

const textLines = (text: string): string => text.replace(/\r\n/g, "\n").replace(/\n$/, "");

const FILE_EXT_RE = /\.([a-z0-9+#_-]+)$/i;

const extensionOf = (filename: string | undefined): string | undefined =>
  filename === undefined ? undefined : FILE_EXT_RE.exec(filename)?.[1];

const pickCodeLanguage = (highlights: HighlightsModule, meta: CardMeta | undefined): string | null => {
  const lang = (meta?.language ?? extensionOf(meta?.filename))?.toLowerCase();
  return lang !== undefined && highlights.isSupportedLanguage(lang) ? lang : null;
};

const codeLineHtml = (highlights: HighlightsModule, code: string, lang: string | null): ReadonlyArray<string> =>
  lang === null
    ? code.split("\n").map(escapeHtml)
    : highlights.codeToTokens(code, { lang, ...highlightThemes(highlights) }).tokens.map(tokenLine);

const codeRange = (filename: string | undefined, start: number, end: number): string =>
  filename === undefined
    ? `<span class="desk-code__range">lines ${start}-${end}</span>`
    : `<span class="desk-code__file">${escapeHtml(filename)}<span class="desk-code__range">:${start}-${end}</span></span>`;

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

export const resolveCarriageReturns = (text: string): string =>
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.split("\r").findLast((segment) => segment !== "") ?? "")
    .join("\n");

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
