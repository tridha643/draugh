import { constants, existsSync } from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page as PlaywrightPage } from "playwright";
import { Duration, Effect, Layer, Option, Schema, Semaphore } from "effect";
import type { CaptureStatus } from "../../domain/api.ts";
import { isAssetName } from "../../domain/assets.ts";
import { assetMimeForFilename, isSafeInlineMime, MAX_BODY_BYTES } from "../../domain/limits.ts";
import { refBounds, unionBounds } from "../../domain/placement.ts";
import { shapeBounds } from "../../domain/canvas.ts";
import type { Bounds } from "../../domain/geo.ts";
import type {
  BoardState,
  CanvasShape,
  CardRecord,
  MarkRecord,
  MarkTarget,
  Palette,
  TweetId,
} from "../../domain/board.ts";
import { escapeHtml } from "../../domain/views.ts";
import { CaptureService, type CaptureServiceShape, type XSnapshotImage } from "../../ports/capture.ts";
import { UnavailableError } from "../../ports/errors.ts";
import { ARROW_DEFS, paletteCss } from "../card-render/surface-kit.ts";
import { cardBody, htmlKitHead, richHead } from "../card-render/card-html.ts";
import { CARD_FONT_LINK } from "../card-render/rich-card.ts";
import { canvasSvg, canvasShapeSvg } from "./canvas-shot.ts";
import { shootXPost, type XShot } from "./x-snapshot.ts";

/** Concurrent Chromium pages. */
const POOL_SIZE = 2;
const DEVICE_SCALE_FACTOR = 2;
/** World-space margin kept around a mark's target box in its crop. */
const CROP_PADDING = 24;
const SHOT_SIDE = 1_568;
const ASSET_ORIGIN = "https://capture.invalid";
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

interface CaptureServiceOptions {
  /** Starts the renderer on first use, and again after `onExit`; tests inject one so vitest never spawns Chromium. */
  readonly launch?: (onExit: () => void) => Promise<PageRenderer>;
  /** Local Draugh origins whose absolute /a/ image URLs may resolve from disk. */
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

const mediaFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      url: Schema.optionalKey(Schema.String),
      snapshotUrl: Schema.optionalKey(Schema.String),
      alt: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.NullOr(Schema.String)),
      articleMarkdown: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
);

const mediaBody = (card: CardRecord): string => {
  const data = Option.getOrUndefined(mediaFields(card.content)) ?? {};
  const image = card.kind === "image";
  const url = image ? data.url : data.snapshotUrl;
  const description = (image ? data.alt : (data.text ?? data.articleMarkdown)) || card.title;
  const alt = escapeHtml(description);
  if (!url?.startsWith("/a/"))
    return `<article style="padding:16px;font:16px/1.5 system-ui;white-space:pre-wrap">${alt}</article>`;
  return `<img style="width:100%;height:100vh;object-fit:contain" src="${ASSET_ORIGIN}${escapeHtml(url)}" alt="${alt}">`;
};

/** Same renderer and style sheets as the sandbox, without the parent bridge or remote font request. */
export const cardMarkup = async (card: CardRecord, palette: Palette): Promise<string> => {
  const style = `<style id="desk-palette">${paletteCss(palette)}</style>`;
  const body =
    card.kind === "image" || card.kind === "x-post"
      ? mediaBody(card)
      : await cardBody(card, card.kind === "trace" ? "" : ASSET_ORIGIN);
  if (card.kind === "html") {
    const prelude = style + htmlKitHead(card);
    if (HEAD_RE.test(body)) {
      return body.replace(HEAD_RE, (head) => `${head}${prelude}`).replace(BODY_RE, (tag) => `${tag}${ARROW_DEFS}`);
    }
    return `${prelude}${ARROW_DEFS}${body}`;
  }
  const css = richHead(card.kind).replace(CARD_FONT_LINK, "");
  return `<!doctype html><html><head><meta charset="utf-8">${style}${css}</head><body>${body}</body></html>`;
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
  const picked =
    mark.target.element?.rect === undefined
      ? ""
      : `<rect x="${mark.target.x}" y="${mark.target.y}" width="${mark.target.w}" height="${mark.target.h}" fill="none"/>`;
  const shapes = mark.shapes.map((s) => SHAPE_MARKUP[s.shape](s, fill(s))).join("");
  const strokes = mark.strokes.map(strokeMarkup).join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.w}" height="${box.h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}">`,
    `<defs><marker id="desk-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker></defs>`,
    `<g stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill-opacity="0.18">${picked}${shapes}${strokes}</g>`,
    `</svg>`,
  ].join("");
};

/** Picks are card-local. Whole-object pins follow their current frame. Ink regions are already in world space. */
const cropTarget = (mark: MarkRecord, card: CardRecord | null, board: BoardState): MarkTarget => {
  const { target } = mark;
  const rect = target.element?.rect;
  if (rect && card) return { ...target, ...rect, x: card.frame.x + rect.x, y: card.frame.y + rect.y };
  if (mark.shapes.length + mark.strokes.length) return target;
  if (target.ref) return { ...target, ...refBounds(board, target.ref) };
  if (card && target.w === card.frame.w && target.h === card.frame.h) return { ...target, ...card.frame };
  return target;
};

/** Scale the entire scene together, keeping the original card layout and the top-left world origin. */
const sceneSize = (bounds: Bounds) => {
  const max = SHOT_SIDE / DEVICE_SCALE_FACTOR;
  const scale = Math.min(1, max / Math.max(bounds.w, bounds.h));
  const width = Math.max(1, Math.min(max, Math.ceil(bounds.w * scale)));
  const height = Math.max(1, Math.min(max, Math.ceil(bounds.h * scale)));
  return { width, height, scale };
};

const sceneJob = (size: ReturnType<typeof sceneSize>, palette: Palette, content: string): RenderJob => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${paletteCss(palette)}
    body{overflow:hidden}main{position:relative;transform-origin:0 0;transform:scale(${size.scale})}
    iframe,svg{position:absolute;left:0;top:0;border:0}</style></head><body><main>${content}</main></body></html>`;
  return { html, width: size.width, height: size.height };
};

/** Deep Dive persists the editable ink separately. Its document offset follows the card after a move. */
const linkedInk = (shape: CanvasShape, frame: Bounds, color: string) => {
  const bounds = shapeBounds(shape);
  const anchor = shape.sectionAnchor;
  const x = anchor ? frame.x + anchor.fallbackDocX : bounds.x;
  const y = anchor ? frame.y + anchor.fallbackDocY : bounds.y;
  return {
    bounds: { ...bounds, x, y },
    svg: `<g transform="translate(${x - bounds.x} ${y - bounds.y})">${canvasShapeSvg({ ...shape, color })}</g>`,
  };
};

export const markCropJob = async (mark: MarkRecord, board: BoardState): Promise<RenderJob> => {
  const card = board.cards.find((item) => item.id === mark.target.cardId) ?? null;
  const { palette } = board;
  const linked =
    card === null
      ? []
      : board.canvasShapes
          .filter((s) => s.markId === mark.id)
          .map((s) => linkedInk(s, card.frame, MARK_COLOR[palette]));
  const target = linked.length
    ? { cardId: mark.target.cardId, ...unionBounds(linked.map((s) => s.bounds)) }
    : cropTarget(mark, card, board);
  const box = cropBoxOf(target);
  const background =
    card === null
      ? canvasSvg(board, box)
      : `<iframe sandbox="allow-scripts" srcdoc="${escapeHtml(await cardMarkup(card, palette))}" style="left:${card.frame.x - box.x}px;top:${card.frame.y - box.y}px;width:${card.frame.w}px;height:${card.frame.h}px"></iframe>`;
  const overlay = linked.length
    ? `<svg width="${box.w}" height="${box.h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" fill="none" stroke="currentColor" stroke-linecap="round">${linked.map((s) => s.svg).join("")}</svg>`
    : markOverlaySvg({ ...mark, target }, palette, box);
  return sceneJob(sceneSize(box), palette, background + overlay);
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
  readonly request: () => { readonly url: () => string; readonly resourceType: () => string };
  readonly fulfill: (options: { readonly body: Buffer; readonly contentType: string }) => Promise<void>;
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

/** Only raster image subresources may read a regular file directly under the asset directory. */
const localImage = async (dir: string, name: string) => {
  const contentType = assetMimeForFilename(name);
  if (!isAssetName(name) || !contentType?.startsWith("image/") || !isSafeInlineMime(contentType)) return;
  await using file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > MAX_BODY_BYTES) return;
  return { contentType, body: await file.readFile() };
};

/** HTTP is never continued, including requests to Draugh's own write endpoints. */
export const installCaptureRouteGuard = async (
  page: Pick<CapturePage, "route">,
  allowedOrigins: ReadonlySet<string>,
  assetsDir?: string,
): Promise<void> => {
  const origins = new Set([...allowedOrigins, ASSET_ORIGIN]);
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    if (!isAllowedCaptureUrl(url, origins)) return route.abort("blockedbyclient");
    const { protocol, pathname } = new URL(url);
    if (protocol !== "http:" && protocol !== "https:") return route.continue();
    if (assetsDir && request.resourceType() === "image" && pathname.startsWith("/a/")) {
      const image = await localImage(assetsDir, pathname.slice(3)).catch(() => undefined);
      if (image) return route.fulfill(image);
    }
    return route.abort("blockedbyclient");
  });
};

/** Reuses up to `POOL_SIZE` guarded pages from `browser`, installing the SSRF route guard on every new page. */
export const createPooledPageRenderer = (
  browser: CaptureBrowser,
  allowedOrigins: ReadonlySet<string>,
  assetsDir?: string,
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
      offline: true,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await context.newPage();
    await installCaptureRouteGuard(page, allowedOrigins, assetsDir);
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
  assetsDir?: string,
): Promise<PageRenderer> => {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  browser.once("disconnected", onExit);
  return createPooledPageRenderer(browser, allowedOrigins, assetsDir);
};

const EMPTY_ORIGINS: ReadonlySet<string> = new Set();

const unavailable = (message: string) => () =>
  new UnavailableError({ message, retryAfterSeconds: RETRY_AFTER_SECONDS });

/** `Pool(2)` Chromium capture: 2x card PNGs and crimson mark crops; `offline` until a launch succeeds. */
export const makeCaptureService = (options: CaptureServiceOptions = {}): Effect.Effect<CaptureServiceShape> =>
  Effect.gen(function* () {
    const allowedOrigins = options.allowedOrigins ?? EMPTY_ORIGINS;
    const launch =
      options.launch ?? ((onExit) => launchPlaywright(allowedOrigins, onExit, undefined, options.assetsDir));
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

    // Prepare the document inside the pool as well, so highlighting and image jobs share its limit.
    const render = (prepare: () => RenderJob | Promise<RenderJob>): Effect.Effect<Uint8Array, UnavailableError> =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          inFlight += 1;
        }),
        () =>
          Effect.tryPromise({ try: acquireRenderer, catch: unavailable("chromium capture is offline") }).pipe(
            Effect.flatMap((ready) =>
              Effect.tryPromise({
                try: async () => ready.render(await prepare()),
                catch: unavailable("chromium capture failed"),
              }),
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
        render(async () => ({
          html: await cardMarkup(card, palette),
          width: viewportSize(card.frame.w),
          height: viewportSize(card.frame.h),
        })),
      renderMarkCrop: (mark, board) => render(() => markCropJob(mark, board)),
      renderCanvas: (board, bounds) => {
        const size = sceneSize(bounds);
        return render(() => sceneJob(size, board.palette, canvasSvg(board, bounds))).pipe(
          Effect.map((png) => ({
            png,
            width: size.width * DEVICE_SCALE_FACTOR,
            height: size.height * DEVICE_SCALE_FACTOR,
            pixelsPerUnit: size.scale * DEVICE_SCALE_FACTOR,
          })),
        );
      },
      captureXPost: makeXCapture(options),
    } satisfies CaptureServiceShape;
  });

export const CaptureServiceLayer = (options: CaptureServiceOptions = {}): Layer.Layer<CaptureService> =>
  Layer.effect(CaptureService, makeCaptureService(options));
