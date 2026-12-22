const FONT_URL_RE = /^https:\/\/(?:fonts\.googleapis\.com\/css2?\?|fonts\.gstatic\.com\/s\/)/;
const FETCH_TIMEOUT_MS = 3_000;
const MAX_CACHED = 100;

interface FontFile {
  readonly body: Buffer;
  readonly contentType: string;
  readonly headers: Record<string, string>;
}

type LoadUrl = (url: string, init: RequestInit) => Promise<Response>;
export type CardFonts = (url: string) => Promise<FontFile | undefined>;

// why: Cards use Apple's system font on an iPhone or Mac, and Linux would swap in a wider one that wraps differently.
export const APPLE_FONT_STAND_IN = `<style>@font-face{font-family:-apple-system;font-weight:100 900;src:url(https://fonts.gstatic.com/s/inter/v21/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2)}</style>`;

const download = async (url: string, load: LoadUrl): Promise<FontFile | undefined> => {
  const response = await load(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) return undefined;
  return {
    body: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") ?? "",
    headers: { "access-control-allow-origin": "*" },
  };
};

// why: the capture browser is offline, so without this a snapshot shows other fonts than the live Card.
export const createCardFonts = (load: LoadUrl = fetch): CardFonts => {
  const cache = new Map<string, Promise<FontFile | undefined>>();
  const loadOnce = async (url: string) => {
    const font = await download(url, load).catch(() => undefined);
    if (font === undefined) cache.delete(url);
    return font;
  };
  return async (url) => {
    if (!FONT_URL_RE.test(url)) return undefined;
    const cached = cache.get(url);
    if (cached) return cached;
    if (cache.size === MAX_CACHED) cache.clear();
    const font = loadOnce(url);
    cache.set(url, font);
    return font;
  };
};
