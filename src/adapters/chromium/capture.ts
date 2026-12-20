import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page as PlaywrightPage } from "playwright";
import { Duration, Effect, Layer, Semaphore } from "effect";
import type { CaptureStatus } from "../../domain/api.ts";
import type { CardRecord, MarkRecord, MarkTarget, Palette, TweetId } from "../../domain/board.ts";
import { escapeHtml } from "../../domain/views.ts";
import { CaptureService, type CaptureServiceShape, type XSnapshotImage } from "../../ports/capture.ts";
import { UnavailableError } from "../../ports/errors.ts";
import { ARROW_DEFS, HTML_KIT_CSS, kitAssets, paletteCss } from "../http/surface-kit.ts";
import { TRACE_CARD_CSS, renderTraceCard } from "../http/trace-card.ts";
import { shootXPost, type XShot } from "./x-snapshot.ts";

/** Concurrent Chromium pages. */
const POOL_SIZE = 2;
const DEVICE_SCALE_FACTOR = 2;
/** World-space margin kept around a mark's target box in its crop. */
const CROP_PADDING = 24;
const MAX_VIEWPORT = 4_096;
const RETRY_AFTER_SECONDS = 10;
/** Whole X capture budget; ingestion continues without a snapshot past it. */
const X_CAPTURE_BUDGET = Duration.seconds(30);

/** One page render at `width` x `height` CSS px; the renderer captures it at 2x DPR. */
export interface RenderJob {
  readonly html: string;
  readonly width: number;
  readonly height: number;
}

export interface PageRenderer {
  readonly render: (job: RenderJob) => Promise<Uint8Array>;
}

export interface CaptureServiceOptions {
  /** Starts the renderer on first use, and again after `onExit`; tests inject one so vitest never spawns Chromium. */
  readonly launch?: (onExit: () => void) => Promise<PageRenderer>;
  /** Local Draugh origins (main + sandbox) headless Chromium may fetch during card/crop capture; empty blocks all HTTP(S). */
  readonly allowedOrigins?: ReadonlySet<string>;
  /** Signed-in Chromium profile used (read-only) for X.com shots; `null` disables them. */
  readonly xProfileDir?: string | null;
  /** Where X shots land as `x-<id>.png`, served at `/a/x-<id>.png`. */
  readonly assetsDir?: string;
  /** Takes the X shot; tests inject one so vitest never opens x.com. */
  readonly shootX?: (profileDir: string, url: string, palette: Palette) => Promise<XShot>;
}

/** Saves the shot as a board asset and returns its served URL and CSS-px size. */
const saveXShot = async (assetsDir: string, id: TweetId, shot: XShot): Promise<XSnapshotImage> => {
  const name = `x-${id}.png`;
  await mkdir(assetsDir, { recursive: true });
  await writeFile(join(assetsDir, name), shot.png);
  return { url: `/a/${name}`, width: shot.width, height: shot.height };
};

/** Never fails: no profile, no assets dir, a capture error, or a timeout all yield `null`. */
const makeXCapture = (options: CaptureServiceOptions): CaptureServiceShape["captureXPost"] => {
  const { xProfileDir = null, assetsDir, shootX = shootXPost } = options;
  return (id, url, palette) => {
    if (xProfileDir === null || assetsDir === undefined || !existsSync(xProfileDir)) return Effect.succeed(null);
    return Effect.tryPromise(async () => saveXShot(assetsDir, id, await shootX(xProfileDir, url, palette))).pipe(
      Effect.timeoutOption(X_CAPTURE_BUDGET),
      Effect.map((shot) => (shot._tag === "Some" ? shot.value : null)),
      Effect.orElseSucceed(() => null),
    );
  };
};

const MARK_COLOR = {
  light: "#d62839",
  peach: "#d62839",
  black: "#f43f5e",
  night: "#f43f5e",
} satisfies Record<Palette, string>;

const HEAD_RE = /<head\b[^>]*>/i;
const BODY_RE = /<body\b[^>]*>/i;

const htmlCapturePrelude = (card: CardRecord, palette: Palette): string => {
  const kit = kitAssets(card.kits);
  const optInCss = kit.css === "" ? "" : `<style id="desk-kits">${kit.css}</style>`;
  const optInJs = kit.js === "" ? "" : `<script>${kit.js}</script>`;
  return `<style id="desk-palette">${paletteCss(palette)}</style><style id="desk-kit">${HTML_KIT_CSS}</style>${optInCss}${optInJs}`;
};

/** Standalone document for a card; HTML cards get the same palette, Sideshow kit, and `#arrow` defs as `/s/:id`. */
export const cardMarkup = (card: CardRecord, palette: Palette): string => {
  if (card.kind === "html") {
    const prelude = htmlCapturePrelude(card, palette);
    if (HEAD_RE.test(card.content)) {
      return card.content
        .replace(HEAD_RE, (head) => `${head}${prelude}`)
        .replace(BODY_RE, (body) => `${body}${ARROW_DEFS}`);
    }
    return `${prelude}${ARROW_DEFS}${card.content}`;
  }
  const style = `<style id="desk-palette">${paletteCss(palette)}</style>`;
  if (card.kind === "trace") {
    const trace = renderTraceCard(card.content, "");
    return `<!doctype html><html><head><meta charset="utf-8">${style}<style id="desk-trace">${TRACE_CARD_CSS}</style></head><body>${trace}</body></html>`;
  }
  const pre = `<pre style="margin:0;padding:16px;font:13px/1.5 'IBM Plex Mono',ui-monospace,monospace;white-space:pre-wrap">${escapeHtml(card.content)}</pre>`;
  return `<!doctype html><html><head><meta charset="utf-8">${style}</head><body>${pre}</body></html>`;
};

type Shape = MarkRecord["shapes"][number];
type Stroke = MarkRecord["strokes"][number];

const SHAPE_MARKUP = {
  rect: (s: Shape, fill: string) =>
    `<rect x="${Math.min(s.x, s.x + s.w)}" y="${Math.min(s.y, s.y + s.h)}" width="${Math.abs(s.w)}" height="${Math.abs(s.h)}" fill="${fill}"/>`,
  ellipse: (s: Shape, fill: string) =>
    `<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" rx="${Math.abs(s.w) / 2}" ry="${Math.abs(s.h) / 2}" fill="${fill}"/>`,
  line: (s: Shape) => `<line x1="${s.x}" y1="${s.y}" x2="${s.x + s.w}" y2="${s.y + s.h}"/>`,
  arrow: (s: Shape) =>
    `<line x1="${s.x}" y1="${s.y}" x2="${s.x + s.w}" y2="${s.y + s.h}" marker-end="url(#desk-arrow)"/>`,
} satisfies Record<Shape["shape"], (s: Shape, fill: string) => string>;

const strokeMarkup = (stroke: Stroke): string => {
  const [first, ...rest] = stroke.points;
  if (first === undefined) return "";
  const d = [`M${first.x} ${first.y}`, ...rest.map((p) => `L${p.x} ${p.y}`)].join(" ");
  return `<path d="${d}" fill="none" stroke-width="${stroke.size}"/>`;
};

/** World-space crop around the mark target, padded so the ink has context. */
export const cropBoxOf = (target: MarkTarget): MarkTarget => ({
  cardId: target.cardId,
  x: target.x - CROP_PADDING,
  y: target.y - CROP_PADDING,
  w: Math.max(target.w, 1) + CROP_PADDING * 2,
  h: Math.max(target.h, 1) + CROP_PADDING * 2,
});

/** Crimson SVG overlay of a mark's strokes and shapes, in world coordinates clipped to `box`. */
export const markOverlaySvg = (mark: MarkRecord, palette: Palette, box: MarkTarget): string => {
  const color = MARK_COLOR[palette];
  const fill = (s: Shape) => (s.hachure ? color : "none");
  const shapes = mark.shapes.map((s) => SHAPE_MARKUP[s.shape](s, fill(s))).join("");
  const strokes = mark.strokes.map(strokeMarkup).join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.w}" height="${box.h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}">`,
    `<defs><marker id="desk-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker></defs>`,
    `<g stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill-opacity="0.18">${shapes}${strokes}</g>`,
    `</svg>`,
  ].join("");
};

/** Crop page: the target card in a sandboxed iframe at its world offset, crimson ink composited on top. */
export const markCropMarkup = (mark: MarkRecord, card: CardRecord | null, palette: Palette): string => {
  const box = cropBoxOf(mark.target);
  const frame =
    card === null
      ? ""
      : `<iframe sandbox="allow-scripts" srcdoc="${escapeHtml(cardMarkup(card, palette))}" style="left:${card.frame.x - box.x}px;top:${card.frame.y - box.y}px;width:${card.frame.w}px;height:${card.frame.h}px"></iframe>`;
  return [
    `<!doctype html><html><head><meta charset="utf-8"><style id="desk-palette">${paletteCss(palette)}</style>`,
    `<style>body{position:relative;overflow:hidden;width:${box.w}px;height:${box.h}px}iframe{position:absolute;border:0}svg{position:absolute;left:0;top:0}</style>`,
    `</head><body>${frame}${markOverlaySvg(mark, palette, box)}</body></html>`,
  ].join("");
};

const viewportSize = (px: number): number => Math.min(MAX_VIEWPORT, Math.max(1, Math.ceil(px)));

const ALLOWED_ABOUT_URLS: ReadonlySet<string> = new Set(["about:blank", "about:srcdoc"]);

/**
 * Capture network allowlist: allows only `about:blank`/`about:srcdoc`, inline `data:`/`blob:` URLs,
 * and `http:`/`https:` requests to the local Draugh origins in `allowedOrigins`. Every external host,
 * private/metadata IP, `file:` URI, or other scheme is blocked to prevent headless Chromium SSRF.
 */
export const isAllowedCaptureUrl = (rawUrl: string, allowedOrigins: ReadonlySet<string>): boolean => {
  const parsed = URL.parse(rawUrl);
  if (parsed === null) return false;
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") return true;
  if (parsed.protocol === "about:") return ALLOWED_ABOUT_URLS.has(parsed.href);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return allowedOrigins.has(parsed.origin);
};

export interface CaptureRoute {
  readonly request: () => { readonly url: () => string };
  readonly continue: () => Promise<void>;
  readonly abort: (errorCode?: string) => Promise<void>;
}

export interface CapturePage {
  readonly route: (
    pattern: string,
    handler: (route: CaptureRoute) => Promise<void>,
  ) => ReturnType<PlaywrightPage["route"]> | Promise<void>;
  readonly setViewportSize: (size: { readonly width: number; readonly height: number }) => Promise<void>;
  readonly goto: (url: string) => ReturnType<PlaywrightPage["goto"]> | Promise<void>;
  readonly setContent: (html: string, options: { readonly waitUntil: "load" }) => Promise<void>;
  readonly screenshot: (options: { readonly type: "png" }) => Promise<Uint8Array>;
}

export interface CaptureBrowserContext {
  readonly newPage: () => Promise<CapturePage>;
  readonly clearCookies: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface CaptureBrowser {
  readonly newContext: (options: {
    readonly viewport: { readonly width: number; readonly height: number };
    readonly deviceScaleFactor: number;
  }) => Promise<CaptureBrowserContext>;
  readonly once: (event: "disconnected", listener: () => void) => void;
}

/** Intercepts every Playwright request on a capture page and aborts anything outside `allowedOrigins` / inline data. */
export const installCaptureRouteGuard = async (
  page: Pick<CapturePage, "route">,
  allowedOrigins: ReadonlySet<string>,
): Promise<void> => {
  await page.route("**/*", (route) =>
    isAllowedCaptureUrl(route.request().url(), allowedOrigins) ? route.continue() : route.abort("blockedbyclient"),
  );
};

/** Reuses up to `POOL_SIZE` guarded pages from `browser`, installing the SSRF route guard on every new page. */
export const createPooledPageRenderer = (
  browser: CaptureBrowser,
  allowedOrigins: ReadonlySet<string>,
): PageRenderer => {
  interface PooledPage {
    readonly context: CaptureBrowserContext;
    readonly page: CapturePage;
    width: number;
    height: number;
  }
  const idle: PooledPage[] = [];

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
    const context = await browser.newContext({
      viewport: { width: job.width, height: job.height },
      deviceScaleFactor: DEVICE_SCALE_FACTOR,
    });
    const page = await context.newPage();
    await installCaptureRouteGuard(page, allowedOrigins);
    return { context, page, width: job.width, height: job.height };
  };

  const recycleOrClose = async (slot: PooledPage): Promise<void> => {
    if (idle.length >= POOL_SIZE) {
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
    render: async (job) => {
      const slot = await acquirePage(job);
      try {
        await slot.page.setContent(job.html, { waitUntil: "load" });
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

/** Lazily launches headless Chromium through Playwright, reusing up to `POOL_SIZE` SSRF-guarded pages across jobs. */
export const launchPlaywright = async (
  allowedOrigins: ReadonlySet<string>,
  onExit: () => void,
  loadPlaywright: () => Promise<PlaywrightLoader> = () => import("playwright"),
): Promise<PageRenderer> => {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  browser.once("disconnected", onExit);
  return createPooledPageRenderer(browser, allowedOrigins);
};

const EMPTY_ORIGINS: ReadonlySet<string> = new Set();

const unavailable = (message: string) => () =>
  new UnavailableError({ message, retryAfterSeconds: RETRY_AFTER_SECONDS });

/** `Pool(2)` Chromium capture: 2x card PNGs and crimson mark crops; `offline` until a launch succeeds. */
export const makeCaptureService = (options: CaptureServiceOptions = {}): Effect.Effect<CaptureServiceShape> =>
  Effect.gen(function* () {
    const allowedOrigins = options.allowedOrigins ?? EMPTY_ORIGINS;
    const launch = options.launch ?? ((onExit) => launchPlaywright(allowedOrigins, onExit));
    const pool = yield* Semaphore.make(POOL_SIZE);
    let renderer: Promise<PageRenderer> | null = null;
    let offline = false;
    let inFlight = 0;

    const forget = (): void => {
      renderer = null;
    };

    const acquireRenderer = (): Promise<PageRenderer> => {
      renderer ??= launch(forget).then(
        (ready) => {
          offline = false;
          return ready;
        },
        (error: unknown) => {
          offline = true;
          forget();
          throw error;
        },
      );
      return renderer;
    };

    const render = (job: RenderJob): Effect.Effect<Uint8Array, UnavailableError> =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          inFlight += 1;
        }),
        () =>
          Effect.tryPromise({ try: acquireRenderer, catch: unavailable("chromium capture is offline") }).pipe(
            Effect.flatMap((ready) =>
              Effect.tryPromise({ try: () => ready.render(job), catch: unavailable("chromium capture failed") }),
            ),
          ),
        () =>
          Effect.sync(() => {
            inFlight -= 1;
          }),
      ).pipe(pool.withPermits(1));

    const status = (): CaptureStatus => {
      if (offline) return "offline";
      return inFlight >= POOL_SIZE ? "busy" : "ready";
    };

    return {
      status: () => Effect.sync(status),
      renderCard: (card, palette) =>
        render({
          html: cardMarkup(card, palette),
          width: viewportSize(card.frame.w),
          height: viewportSize(card.frame.h),
        }),
      renderMarkCrop: (mark, card, palette) => {
        const box = cropBoxOf(mark.target);
        return render({
          html: markCropMarkup(mark, card, palette),
          width: viewportSize(box.w),
          height: viewportSize(box.h),
        });
      },
      captureXPost: makeXCapture(options),
    } satisfies CaptureServiceShape;
  });

export const CaptureServiceLayer = (options: CaptureServiceOptions = {}): Layer.Layer<CaptureService> =>
  Layer.effect(CaptureService, makeCaptureService(options));
