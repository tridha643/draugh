import { Effect, Semaphore } from "effect";

const FONT_URL_RES = {
  stylesheet: /^https:\/\/fonts\.googleapis\.com\/css2?\?/,
  font: /^https:\/\/fonts\.gstatic\.com\/s\//,
};
export const isFontType = (resourceType: string): resourceType is keyof typeof FONT_URL_RES =>
  resourceType === "stylesheet" || resourceType === "font";
const FETCH_TIMEOUT_MS = 3_000;
const MAX_CACHED = 100;
const MAX_FONT_BYTES = 1_000_000;
const MAX_DOWNLOADS = 6;
export const MAX_FONTS_PER_RENDER = 40;

interface FontFile {
  readonly body: Buffer;
  readonly contentType: string;
  readonly headers: Record<string, string>;
}

type LoadUrl = (url: string, init: RequestInit) => Promise<Response>;
export type CardFonts = (url: string, resourceType: string) => Promise<FontFile | undefined>;

// why: Cards use Apple's system font on an iPhone or Mac, and Linux would swap in a wider one that wraps differently.
export const APPLE_FONT_STAND_IN = `<style>@font-face{font-family:-apple-system;font-weight:100 900;src:url(https://fonts.gstatic.com/s/inter/v21/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2)}</style>`;

const readBody = async (response: Response): Promise<Buffer | undefined> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_FONT_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const download = async (url: string, load: LoadUrl): Promise<FontFile | undefined> => {
  const response = await load(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const body = response.ok ? await readBody(response) : undefined;
  return (
    body && {
      body,
      contentType: response.headers.get("content-type") ?? "",
      headers: { "access-control-allow-origin": "*" },
    }
  );
};

// why: the capture browser is offline, so without this a snapshot shows other fonts than the live Card.
export const createCardFonts = (load: LoadUrl = fetch): CardFonts => {
  const cache = new Map<string, Promise<FontFile | undefined>>();
  const downloads = Semaphore.makeUnsafe(MAX_DOWNLOADS);
  const loadOnce = async (url: string) => {
    const slot = downloads.withPermits(1);
    const font = await Effect.runPromise(slot(Effect.promise(() => download(url, load).catch(() => undefined))));
    if (font === undefined) cache.delete(url);
    return font;
  };
  return async (url, resourceType) => {
    if (!isFontType(resourceType) || !FONT_URL_RES[resourceType].test(url)) return undefined;
    const cached = cache.get(url);
    if (cached) return cached;
    if (cache.size === MAX_CACHED) cache.clear();
    const font = loadOnce(url);
    cache.set(url, font);
    return font;
  };
};
