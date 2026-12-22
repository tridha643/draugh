import type { CardKind } from "../../domain/card-meta.ts";
import type { Palette } from "../../domain/board.ts";
import { cardBody, htmlKitHead, richHead, type SandboxCard } from "../card-render/card-html.ts";
import { CARD_FONT_LINK } from "../card-render/rich-card-css.ts";
import { ARROW_DEFS } from "../card-render/surface-kit.ts";
import { paletteCss } from "../card-render/palette-tokens.ts";
import { createSandboxAssetCatalog, type SandboxStaticAsset } from "./sandbox-assets.ts";
import {
  BRIDGE_TEMPLATE,
  PALETTE_SWITCH_TEMPLATE,
  bridgeJs,
  paletteSwitchJs,
  jsonForScript,
} from "./sandbox-bridge.ts";
import { allowedParentOrigins } from "./sandbox-csp.ts";

export const SANDBOX_ASSETS = createSandboxAssetCatalog(BRIDGE_TEMPLATE, PALETTE_SWITCH_TEMPLATE);

const insertAfter = (html: string, pattern: RegExp, insert: string): string | null => {
  const match = pattern.exec(html);
  if (match === null) return null;
  const at = match.index + match[0].length;
  return `${html.slice(0, at)}${insert}${html.slice(at)}`;
};

const HEAD_OPEN_RE = /<head\b[^>]*>/i;
const HTML_OPEN_RE = /<html\b[^>]*>/i;
const BODY_OPEN_RE = /<body\b[^>]*>/i;

const injectIntoDocument = (html: string, head: string, body: string): string => {
  const withHead = insertAfter(html, HEAD_OPEN_RE, head) ?? insertAfter(html, HTML_OPEN_RE, `<head>${head}</head>`);
  const doc = withHead ?? `${head}${html}`;
  return insertAfter(doc, BODY_OPEN_RE, body) ?? `${doc}${body}`;
};

const stylesheetLink = (origin: string, asset: SandboxStaticAsset): string =>
  `<link rel="stylesheet" href="${origin}${asset.path}">`;

const scriptTag = (origin: string, asset: SandboxStaticAsset): string =>
  `<script src="${origin}${asset.path}"></script>`;

const externalRichHead = (kind: CardKind, origin: string): string => {
  if (kind === "trace") return `${CARD_FONT_LINK}${stylesheetLink(origin, SANDBOX_ASSETS.traceCardCss)}`;
  return richHead(kind) === "" ? "" : `${CARD_FONT_LINK}${stylesheetLink(origin, SANDBOX_ASSETS.richCardCss)}`;
};

const externalHtmlKitHead = (card: SandboxCard, origin: string): string => {
  if (card.kind !== "html") return "";
  const parts = [stylesheetLink(origin, SANDBOX_ASSETS.htmlKitCss)];
  for (const kit of new Set(card.kits ?? [])) {
    const css = SANDBOX_ASSETS.kitCss.get(kit);
    if (css !== undefined) parts.push(stylesheetLink(origin, css));
    const js = SANDBOX_ASSETS.kitJs.get(kit);
    if (js !== undefined) parts.push(scriptTag(origin, js));
  }
  return parts.join("");
};

export const wrapSandboxDocument = (
  card: SandboxCard,
  body: string,
  palette: Palette,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): string => {
  const baseHead = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="desk-palette">${paletteCss(palette)}</style>`,
  ];
  const tailHead =
    externalAssetOrigin === undefined
      ? [
          htmlKitHead(card),
          richHead(card.kind),
          `<script>${bridgeJs(card.id, mainOrigin, extraParentOrigins)}</script>`,
          `<script>${paletteSwitchJs(mainOrigin, extraParentOrigins)}</script>`,
        ]
      : [
          externalHtmlKitHead(card, externalAssetOrigin),
          externalRichHead(card.kind, externalAssetOrigin),
          `<script id="desk-boot" type="application/json">${jsonForScript({
            cardId: card.id,
            allowedOrigins: allowedParentOrigins(mainOrigin, extraParentOrigins),
          })}</script>`,
          scriptTag(externalAssetOrigin, SANDBOX_ASSETS.bridge),
          scriptTag(externalAssetOrigin, SANDBOX_ASSETS.paletteSwitch),
        ];
  const head = [...baseHead, ...tailHead].join("");
  if (card.kind === "html" && HTML_OPEN_RE.test(body)) return injectIntoDocument(body, head, ARROW_DEFS);
  return `<!doctype html><html><head>${head}</head><body>${ARROW_DEFS}${body}</body></html>`;
};

export const renderSandboxDocument = async (
  card: SandboxCard,
  palette: Palette,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string> = [],
  assetOrigin = mainOrigin,
  externalAssetOrigin?: string,
): Promise<string> =>
  wrapSandboxDocument(
    card,
    await cardBody(card, assetOrigin),
    palette,
    mainOrigin,
    extraParentOrigins,
    externalAssetOrigin,
  );
