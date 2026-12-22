import type { CardId, CardKind, CardMeta, HtmlKit } from "../../domain/board.ts";
import { escapeHtml } from "../../domain/views.ts";
import {
  CARD_FONT_LINK,
  RICH_CARD_CSS,
  renderCodeCard,
  renderDiffCard,
  renderJsonCard,
  renderMarkdownCard,
  renderTerminalCard,
} from "./rich-card.ts";
import { renderShaderCard } from "./shader-card.ts";
import { HTML_KIT_CSS, kitAssets } from "./surface-kit.ts";
import { TRACE_CARD_CSS, renderTraceCard } from "./trace-card.ts";

export interface SandboxCard {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly content: string;
  /** Content version (`baseVersion` or commit SHA) for O(1) render-cache keys without hashing `content`. */
  readonly version?: string | undefined;
  readonly kits?: ReadonlyArray<HtmlKit> | undefined;
  /** Render hints for `code`, `terminal`, and `diff` cards. */
  readonly meta?: CardMeta | undefined;
  /** Card title, shown in the terminal window chrome. */
  readonly title?: string | undefined;
}

const RICH_HEAD = `${CARD_FONT_LINK}<style id="desk-rich">${RICH_CARD_CSS}</style>`;

/** Instrument Sans and the sheet for each kind Draugh renders itself: editorial rich cards, or trace rows. */
const HEAD_BY_KIND: ReadonlyMap<CardKind, string> = new Map([
  ["md", RICH_HEAD],
  ["diff", RICH_HEAD],
  ["code", RICH_HEAD],
  ["terminal", RICH_HEAD],
  ["json", RICH_HEAD],
  ["trace", `${CARD_FONT_LINK}<style id="desk-trace">${TRACE_CARD_CSS}</style>`],
]);

const HTML_ASSET_ATTR_RE = /\b(src|poster)\s*=\s*(["'])(\/a\/[a-z0-9][a-z0-9_.-]{0,136})\2/gi;

/** Rewrites root-relative `/a/:id` `src` and `poster` attributes in HTML cards onto Draugh's main origin. */
const rewriteHtmlAssetUrls = (html: string, mainOrigin: string): string =>
  html.replace(
    HTML_ASSET_ATTR_RE,
    (_match, attr: string, quote: string, path: string) => `${attr}=${quote}${mainOrigin}${path}${quote}`,
  );

type BodyRenderer = (card: SandboxCard, mainOrigin: string) => string | Promise<string>;

/** Kinds Draugh renders itself; any other non-HTML kind shows as escaped text. */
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

/** Built-in Sideshow kit plus any requested opt-in kits, injected for HTML cards only. */
export const htmlKitHead = (card: SandboxCard): string => {
  if (card.kind !== "html") return "";
  const kit = kitAssets(card.kits);
  const optInCss = kit.css === "" ? "" : `<style id="desk-kits">${kit.css}</style>`;
  const optInJs = kit.js === "" ? "" : `<script>${kit.js}</script>`;
  return `<style id="desk-kit">${HTML_KIT_CSS}</style>${optInCss}${optInJs}`;
};
