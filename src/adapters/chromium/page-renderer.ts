import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Page as PlaywrightPage } from "playwright";
import type { LayoutCapture, LayoutOptions } from "../../domain/card-layout.ts";
import { isAssetName } from "../../domain/assets.ts";
import { assetMimeForFilename, isSafeInlineMime, MAX_BODY_BYTES } from "../../domain/limits.ts";
import { type CardFonts, createCardFonts, isFontType, MAX_FONTS_PER_RENDER } from "./card-fonts.ts";
import { inspectPage } from "./inspect-page.ts";
import { type RenderJob, ASSET_ORIGIN, DEVICE_SCALE_FACTOR } from "./mark-crop.ts";

export const POOL_SIZE = 2;
// why: Playwright keeps every request of a page in memory until its context closes.
const MAX_RENDERS_PER_PAGE = 100;

export interface PageRenderer {
  readonly inspect: (job: RenderJob, options: LayoutOptions) => Promise<LayoutCapture>;
  readonly render: (job: RenderJob) => Promise<Uint8Array>;
}

const ALLOWED_ABOUT_URLS: ReadonlySet<string> = new Set(["about:blank", "about:srcdoc"]);

export const isAllowedCaptureUrl = (rawUrl: string, allowedOrigins: ReadonlySet<string>): boolean => {
  const parsed = URL.parse(rawUrl);
  if (parsed === null) return false;
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") return true;
  if (parsed.protocol === "about:") return ALLOWED_ABOUT_URLS.has(parsed.href);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return allowedOrigins.has(parsed.origin);
};

export interface CaptureRoute {
  readonly request: () => { readonly url: () => string; readonly resourceType: () => string };
  readonly fulfill: (options: {
    readonly body: Buffer;
    readonly contentType: string;
    readonly headers?: Record<string, string>;
  }) => Promise<void>;
  readonly continue: () => Promise<void>;
  readonly abort: (errorCode?: string) => Promise<void>;
}

interface CapturePage {
  readonly route: (
    pattern: string,
    handler: (route: CaptureRoute) => Promise<void>,
  ) => ReturnType<PlaywrightPage["route"]> | Promise<void>;
  readonly setViewportSize: (size: { readonly width: number; readonly height: number }) => Promise<void>;
  readonly goto: (url: string) => ReturnType<PlaywrightPage["goto"]> | Promise<void>;
  readonly setContent: (html: string, options: { readonly waitUntil: "load" }) => Promise<void>;
  readonly screenshot: (options: { readonly type: "png" }) => Promise<Uint8Array>;
}

const isPlaywrightPage = (page: CapturePage): page is PlaywrightPage => "context" in page;

interface CaptureBrowserContext {
  readonly newPage: () => Promise<CapturePage>;
  readonly clearCookies: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface CaptureBrowser {
  readonly newContext: (options: {
    readonly viewport: { readonly width: number; readonly height: number };
    readonly deviceScaleFactor: number;
    readonly offline: true;
    readonly serviceWorkers: "block";
    readonly acceptDownloads: false;
  }) => Promise<CaptureBrowserContext>;
  readonly once: (event: "disconnected", listener: () => void) => void;
}

// why: a Card such as a Projection keeps its page in a text asset, because the page is over the Card limit.
const isReadable = (contentType: string, resourceType: string): boolean =>
  resourceType === "fetch"
    ? contentType === "text/plain"
    : resourceType === "image" && contentType.startsWith("image/") && isSafeInlineMime(contentType);

const localAsset = async (dir: string, name: string, resourceType: string) => {
  const contentType = assetMimeForFilename(name);
  if (!isAssetName(name) || contentType === null || !isReadable(contentType, resourceType)) return;
  await using file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > MAX_BODY_BYTES) return;
  const headers = resourceType === "fetch" ? { headers: { "Access-Control-Allow-Origin": "*" } } : {};
  return { contentType, body: await file.readFile(), ...headers };
};

const sharedFonts = createCardFonts();

export const installCaptureRouteGuard = async (
  page: Pick<CapturePage, "route">,
  allowedOrigins: ReadonlySet<string>,
  assetsDir?: string,
  cardFont: CardFonts = sharedFonts,
): Promise<void> => {
  const origins = new Set([...allowedOrigins, ASSET_ORIGIN]);
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    const font = await cardFont(url, request.resourceType());
    if (font) return route.fulfill(font);
    if (!isAllowedCaptureUrl(url, origins)) return route.abort("blockedbyclient");
    const { protocol, pathname } = new URL(url);
    if (protocol !== "http:" && protocol !== "https:") return route.continue();
    if (assetsDir && pathname.startsWith("/a/")) {
      const asset = await localAsset(assetsDir, pathname.slice(3), request.resourceType()).catch(() => undefined);
      if (asset) return route.fulfill(asset);
    }
    return route.abort("blockedbyclient");
  });
};

const LOADING_ATTRIBUTE = "data-draugh-loading";

// why: such a Card draws after the load event. A page that never finishes is captured as it stands.
const waitUntilDrawn = async (page: PlaywrightPage): Promise<void> => {
  const drawn = (selector: string) => document.querySelector(selector) === null;
  await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame.waitForFunction(drawn, `[${LOADING_ATTRIBUTE}]`, { timeout: 10_000 }).catch(() => undefined),
      ),
  );
};

export const createPooledPageRenderer = (
  browser: CaptureBrowser,
  allowedOrigins: ReadonlySet<string>,
  assetsDir?: string,
  cardFont: CardFonts = sharedFonts,
): PageRenderer => {
  interface PooledPage {
    readonly context: CaptureBrowserContext;
    readonly page: CapturePage;
    readonly fonts: { left: number };
    width: number;
    height: number;
    renders: number;
  }
  const idle: PooledPage[] = [];

  const createPage = async (job: RenderJob): Promise<PooledPage> => {
    const context = await browser.newContext({
      viewport: { width: job.width, height: job.height },
      deviceScaleFactor: DEVICE_SCALE_FACTOR,
      offline: true,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await context.newPage();
    const fonts = { left: MAX_FONTS_PER_RENDER };
    await installCaptureRouteGuard(page, allowedOrigins, assetsDir, async (url, resourceType) =>
      isFontType(resourceType) && fonts.left-- > 0 ? cardFont(url, resourceType) : undefined,
    );
    return { context, page, fonts, width: job.width, height: job.height, renders: 0 };
  };

  const acquirePage = async (job: RenderJob): Promise<PooledPage> => {
    const reused = idle.pop();
    if (reused !== undefined) {
      if (reused.width !== job.width || reused.height !== job.height) {
        await reused.page.setViewportSize({ width: job.width, height: job.height });
        reused.width = job.width;
        reused.height = job.height;
      }
      return reused;
    }
    return createPage(job);
  };

  const recycleOrClose = async (slot: PooledPage): Promise<void> => {
    slot.renders += 1;
    if (idle.length >= POOL_SIZE || slot.renders === MAX_RENDERS_PER_PAGE) {
      await slot.context.close().catch(() => undefined);
      return;
    }
    try {
      await slot.page.goto("about:blank");
      await slot.context.clearCookies();
      idle.push(slot);
    } catch {
      await slot.context.close().catch(() => undefined);
    }
  };

  return {
    inspect: async (job, options) => {
      const { page, context } = await createPage(job);
      try {
        if (!isPlaywrightPage(page)) throw new Error("Layout inspection needs Chromium");
        return await inspectPage(page, job, options);
      } finally {
        await context.close().catch(() => undefined);
      }
    },
    render: async (job) => {
      const slot = await acquirePage(job);
      slot.fonts.left = MAX_FONTS_PER_RENDER;
      try {
        await slot.page.setContent(job.html, { waitUntil: "load" });
        if (job.html.includes(LOADING_ATTRIBUTE) && isPlaywrightPage(slot.page)) await waitUntilDrawn(slot.page);
        const png = new Uint8Array(await slot.page.screenshot({ type: "png" }));
        await recycleOrClose(slot);
        return png;
      } catch (err) {
        await slot.context.close().catch(() => undefined);
        throw err;
      }
    },
  };
};

interface PlaywrightLoader {
  readonly chromium: {
    readonly launch: (options: { readonly headless: boolean }) => Promise<CaptureBrowser>;
  };
}

export const launchPlaywright = async (
  allowedOrigins: ReadonlySet<string>,
  onExit: () => void,
  loadPlaywright: () => Promise<PlaywrightLoader> = () => import("playwright"),
  assetsDir?: string,
): Promise<PageRenderer> => {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  browser.once("disconnected", onExit);
  return createPooledPageRenderer(browser, allowedOrigins, assetsDir);
};

export const EMPTY_ORIGINS: ReadonlySet<string> = new Set();
