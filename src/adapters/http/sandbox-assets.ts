import { hash } from "node:crypto";
import { HTML_KITS, type HtmlKit } from "../../domain/board.ts";
import { strongEtag, type EncodedCache } from "./http-cache.ts";
import { RICH_CARD_CSS } from "../card-render/rich-card.ts";
import { HTML_KIT_CSS, kitAssets } from "../card-render/surface-kit.ts";
import { TRACE_CARD_CSS } from "../card-render/trace-card.ts";

export interface SandboxStaticAsset {
  readonly path: string;
  readonly contentType: string;
  readonly body: Buffer;
  readonly etag: string;
  readonly encoded: EncodedCache;
}

interface SandboxAssetCatalog {
  readonly bridge: SandboxStaticAsset;
  readonly paletteSwitch: SandboxStaticAsset;
  readonly htmlKitCss: SandboxStaticAsset;
  readonly richCardCss: SandboxStaticAsset;
  readonly traceCardCss: SandboxStaticAsset;
  readonly kitCss: ReadonlyMap<HtmlKit, SandboxStaticAsset>;
  readonly kitJs: ReadonlyMap<HtmlKit, SandboxStaticAsset>;
  readonly byFilename: ReadonlyMap<string, SandboxStaticAsset>;
}

const JS_MIME = "text/javascript; charset=utf-8";
const CSS_MIME = "text/css; charset=utf-8";

const makeAsset = (
  byFilename: Map<string, SandboxStaticAsset>,
  stem: string,
  ext: "js" | "css",
  source: string,
): SandboxStaticAsset => {
  const body = Buffer.from(source, "utf8");
  const digest = hash("sha256", body, "hex").slice(0, 12);
  const filename = `${stem}.${digest}.${ext}`;
  const asset: SandboxStaticAsset = {
    path: `/s/_assets/${filename}`,
    contentType: ext === "js" ? JS_MIME : CSS_MIME,
    body,
    etag: strongEtag(body),
    encoded: {},
  };
  byFilename.set(filename, asset);
  return asset;
};

const BOOT_EXPR = 'JSON.parse(document.getElementById("desk-boot").textContent)';

/** Builds immutable content-hashed `/s/_assets/*` bundles directly from the canonical inline templates. */
export const createSandboxAssetCatalog = (
  bridgeTemplate: string,
  paletteSwitchTemplate: string,
): SandboxAssetCatalog => {
  const byFilename = new Map<string, SandboxStaticAsset>();
  const externalBridge = bridgeTemplate
    .replace("__CARD_ID__", `(${BOOT_EXPR}).cardId`)
    .replace("__ALLOWED_ORIGINS__", `(${BOOT_EXPR}).allowedOrigins`);
  const externalPaletteSwitch = paletteSwitchTemplate.replace("__ALLOWED_ORIGINS__", `(${BOOT_EXPR}).allowedOrigins`);

  const bridge = makeAsset(byFilename, "bridge", "js", externalBridge);
  const paletteSwitch = makeAsset(byFilename, "palette-switch", "js", externalPaletteSwitch);
  const htmlKitCss = makeAsset(byFilename, "html-kit", "css", HTML_KIT_CSS);
  const richCardCss = makeAsset(byFilename, "rich-card", "css", RICH_CARD_CSS);
  const traceCardCss = makeAsset(byFilename, "trace-card", "css", TRACE_CARD_CSS);

  const kitCss = new Map<HtmlKit, SandboxStaticAsset>();
  const kitJs = new Map<HtmlKit, SandboxStaticAsset>();
  for (const kit of HTML_KITS) {
    const assets = kitAssets([kit]);
    kitCss.set(kit, makeAsset(byFilename, `kit-${kit}`, "css", assets.css));
    if (assets.js !== "") kitJs.set(kit, makeAsset(byFilename, `kit-${kit}`, "js", assets.js));
  }

  return { bridge, paletteSwitch, htmlKitCss, richCardCss, traceCardCss, kitCss, kitJs, byFilename };
};
