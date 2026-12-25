import { createHash } from "node:crypto";
import type { Palette } from "../../domain/board.ts";
import { cardBody, type SandboxCard } from "../card-render/card-html.ts";
import { strongEtag, type CacheStatus, type EncodedCache, type LruCache, type LruLimits } from "./http-cache.ts";
import type { SandboxServerDeps } from "./sandbox.ts";
import { wrapSandboxDocument } from "./sandbox-document.ts";

export interface RenderedDocument {
  readonly body: Buffer;
  readonly etag: string;
  readonly encoded: EncodedCache;
}

export const RENDER_CACHE_LIMITS: LruLimits = { maxEntries: 128, maxBytes: 16 * 1024 * 1024 };
export const BODY_CACHE_LIMITS: LruLimits = { maxEntries: 512, maxBytes: 16 * 1024 * 1024 };

type RenderCache = LruCache<string, RenderedDocument>;

export interface SandboxCaches {
  readonly docs: RenderCache;
  readonly bodies: LruCache<string, string>;
  readonly csp: Map<string, string>;
}

const contentIdentity = (card: SandboxCard, prefix: string): string =>
  card.version !== undefined
    ? `${prefix}:${card.version}:${card.content.length}`
    : createHash("sha256").update(prefix).update(card.content).digest("base64url");

const bodyKey = (card: SandboxCard, assetOrigin: string): string =>
  contentIdentity(card, JSON.stringify([card.id, card.kind, card.title, card.meta, assetOrigin]));

const renderKey = (
  card: SandboxCard,
  palette: Palette,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): string =>
  contentIdentity(
    card,
    JSON.stringify([
      card.id,
      card.kind,
      card.title,
      card.kits,
      card.meta,
      palette,
      mainOrigin,
      extraParentOrigins,
      externalAssetOrigin,
    ]),
  );

const cachedCardBody = async (
  bodies: LruCache<string, string>,
  card: SandboxCard,
  assetOrigin: string,
): Promise<string> => {
  const key = bodyKey(card, assetOrigin);
  const cached = bodies.get(key);
  if (cached !== undefined) return cached;
  const rendered = await cardBody(card, assetOrigin);
  bodies.set(key, rendered);
  return rendered;
};

export const renderCachedDocument = async (
  caches: SandboxCaches,
  card: SandboxCard,
  palette: Palette,
  { mainOrigin, assetOrigin }: Pick<SandboxServerDeps, "mainOrigin" | "assetOrigin">,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): Promise<readonly [RenderedDocument, CacheStatus]> => {
  const key = renderKey(card, palette, mainOrigin, extraParentOrigins, externalAssetOrigin);
  const cached = caches.docs.get(key);
  if (cached !== undefined) return [cached, "hit"];
  const bodyHtml = await cachedCardBody(caches.bodies, card, assetOrigin ?? mainOrigin);
  const html = wrapSandboxDocument(card, bodyHtml, palette, mainOrigin, extraParentOrigins, externalAssetOrigin);
  const body = Buffer.from(html, "utf8");
  const doc: RenderedDocument = { body, etag: strongEtag(body), encoded: {} };
  caches.docs.set(key, doc);
  return [doc, "miss"];
};
