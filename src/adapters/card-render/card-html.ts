import type { CardId } from "../../domain/board-ids.ts";
import type { CardKind, CardMeta, HtmlKit } from "../../domain/card-meta.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import { CARD_FONT_LINK, RICH_CARD_CSS } from "./rich-card-css.ts";
import { renderCodeCard, renderTerminalCard } from "./rich-card.ts";
import { renderDiffCard } from "./diff-card.ts";
import { renderJsonCard } from "./json-card.ts";
import { renderMarkdownCard } from "./markdown-card.ts";
import { renderShaderCard } from "./shader-card.ts";
import { HTML_KIT_CSS } from "./surface-kit.ts";
import { kitAssets } from "./kit-assets.ts";
import { TRACE_CARD_CSS, renderTraceCard } from "./trace-card.ts";

export interface SandboxCard {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly content: string;
  readonly version?: string | undefined;
  readonly kits?: ReadonlyArray<HtmlKit> | undefined;
  readonly meta?: CardMeta | undefined;
  readonly title?: string | undefined;
}

const RICH_HEAD = `${CARD_FONT_LINK}<style id="desk-rich">${RICH_CARD_CSS}</style>`;

const HEAD_BY_KIND: ReadonlyMap<CardKind, string> = new Map([
  ["md", RICH_HEAD],
  ["diff", RICH_HEAD],
  ["code", RICH_HEAD],
  ["terminal", RICH_HEAD],
  ["json", RICH_HEAD],
  ["trace", `${CARD_FONT_LINK}<style id="desk-trace">${TRACE_CARD_CSS}</style>`],
]);

const HTML_ASSET_ATTR_RE = /\b(src|poster)\s*=\s*(["'])(\/a\/[a-z0-9][a-z0-9_.-]{0,136})\2/gi;

const rewriteHtmlAssetUrls = (html: string, mainOrigin: string): string =>
  html.replace(
    HTML_ASSET_ATTR_RE,
    (_match, attr: string, quote: string, path: string) => `${attr}=${quote}${mainOrigin}${path}${quote}`,
  );

type BodyRenderer = (card: SandboxCard, mainOrigin: string) => string | Promise<string>;

const BODY_RENDERERS: ReadonlyMap<CardKind, BodyRenderer> = new Map<CardKind, BodyRenderer>([
  ["html", (card, mainOrigin) => rewriteHtmlAssetUrls(card.content, mainOrigin)],
  ["md", (card, mainOrigin) => renderMarkdownCard(card.content, mainOrigin)],
  ["diff", (card) => renderDiffCard(card.content, card.meta?.diffLayout)],
  ["code", (card) => renderCodeCard(card.content, card.meta)],
  ["terminal", (card) => renderTerminalCard(card.content, card.meta, card.title ?? "terminal")],
  ["json", (card) => renderJsonCard(card.content)],
  ["shader", (card) => renderShaderCard(card.content)],
  ["trace", (card, mainOrigin) => renderTraceCard(card.content, mainOrigin)],
]);

export const cardBody = (card: SandboxCard, mainOrigin: string): string | Promise<string> =>
  BODY_RENDERERS.get(card.kind)?.(card, mainOrigin) ?? `<pre class="desk-text">${escapeHtml(card.content)}</pre>`;

export const richHead = (kind: CardKind): string => HEAD_BY_KIND.get(kind) ?? "";

export const htmlKitHead = (card: SandboxCard): string => {
  if (card.kind !== "html") return "";
  const kit = kitAssets(card.kits);
  const optInCss = kit.css === "" ? "" : `<style id="desk-kits">${kit.css}</style>`;
  const optInJs = kit.js === "" ? "" : `<script>${kit.js}</script>`;
  return `<style id="desk-kit">${HTML_KIT_CSS}</style>${optInCss}${optInJs}`;
};
