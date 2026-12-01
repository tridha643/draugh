import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Duration, Effect, Layer, Semaphore } from "effect";
import type { CaptureStatus } from "../../domain/api.ts";
import type { CardRecord, MarkRecord, MarkTarget, Palette, TweetId } from "../../domain/board.ts";
import { escapeHtml } from "../../domain/views.ts";
import { CaptureService, type CaptureServiceShape, type XSnapshotImage } from "../../ports/capture.ts";
import { UnavailableError } from "../../ports/errors.ts";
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
  /** Starts the renderer on first use; tests inject one so vitest never spawns Chromium. */
  readonly launch?: () => Promise<PageRenderer>;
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

interface PaletteTokens {
  readonly ground: string;
  readonly surface: string;
  readonly ink: string;
  readonly rule: string;
  readonly mark: string;
}

const PALETTE_TOKENS = {
  light: { ground: "#ffffff", surface: "#f6f6f7", ink: "#111113", rule: "#e5e5ea", mark: "#d62839" },
  peach: { ground: "#faf2e9", surface: "#fff9f2", ink: "#1f1915", rule: "#e8dacb", mark: "#d62839" },
  black: { ground: "#09090b", surface: "#111114", ink: "#f2f2f2", rule: "#232329", mark: "#f43f5e" },
  night: { ground: "#101028", surface: "#0a0a1e", ink: "#f2f2f2", rule: "#2a2c57", mark: "#f43f5e" },
} satisfies Record<Palette, PaletteTokens>;

const PALETTE_STYLE = {
  light: `<style>:root{--desk-ground:${PALETTE_TOKENS.light.ground};--desk-surface:${PALETTE_TOKENS.light.surface};--desk-ink:${PALETTE_TOKENS.light.ink};--desk-rule:${PALETTE_TOKENS.light.rule};--desk-mark:${PALETTE_TOKENS.light.mark}}html,body{margin:0;background:var(--desk-ground);color:var(--desk-ink)}</style>`,
  peach: `<style>:root{--desk-ground:${PALETTE_TOKENS.peach.ground};--desk-surface:${PALETTE_TOKENS.peach.surface};--desk-ink:${PALETTE_TOKENS.peach.ink};--desk-rule:${PALETTE_TOKENS.peach.rule};--desk-mark:${PALETTE_TOKENS.peach.mark}}html,body{margin:0;background:var(--desk-ground);color:var(--desk-ink)}</style>`,
  black: `<style>:root{--desk-ground:${PALETTE_TOKENS.black.ground};--desk-surface:${PALETTE_TOKENS.black.surface};--desk-ink:${PALETTE_TOKENS.black.ink};--desk-rule:${PALETTE_TOKENS.black.rule};--desk-mark:${PALETTE_TOKENS.black.mark}}html,body{margin:0;background:var(--desk-ground);color:var(--desk-ink)}</style>`,
  night: `<style>:root{--desk-ground:${PALETTE_TOKENS.night.ground};--desk-surface:${PALETTE_TOKENS.night.surface};--desk-ink:${PALETTE_TOKENS.night.ink};--desk-rule:${PALETTE_TOKENS.night.rule};--desk-mark:${PALETTE_TOKENS.night.mark}}html,body{margin:0;background:var(--desk-ground);color:var(--desk-ink)}</style>`,
} satisfies Record<Palette, string>;

const paletteStyle = (palette: Palette): string => PALETTE_STYLE[palette];

const HEAD_RE = /<head\b[^>]*>/i;

/** Standalone document for a card; HTML cards keep their own markup, other kinds render as escaped text. */
export const cardMarkup = (card: CardRecord, palette: Palette): string => {
  const style = paletteStyle(palette);
  if (card.kind === "html") {
    return HEAD_RE.test(card.content)
      ? card.content.replace(HEAD_RE, (head) => `${head}${style}`)
      : `${style}${card.content}`;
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
  const color = PALETTE_TOKENS[palette].mark;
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
    `<!doctype html><html><head><meta charset="utf-8">${paletteStyle(palette)}`,
    `<style>body{position:relative;overflow:hidden;width:${box.w}px;height:${box.h}px}iframe{position:absolute;border:0}svg{position:absolute;left:0;top:0}</style>`,
    `</head><body>${frame}${markOverlaySvg(mark, palette, box)}</body></html>`,
  ].join("");
};

const viewportSize = (px: number): number => Math.min(MAX_VIEWPORT, Math.max(1, Math.ceil(px)));

/** Lazily launches headless Chromium through Playwright, reusing up to `POOL_SIZE` reset pages across jobs. */
const launchPlaywright = async (): Promise<PageRenderer> => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  type BrowserContext = Awaited<ReturnType<typeof browser.newContext>>;
  type Page = Awaited<ReturnType<BrowserContext["newPage"]>>;
  interface PooledPage {
    readonly context: BrowserContext;
    readonly page: Page;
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

const unavailable = (message: string) => () =>
  new UnavailableError({ message, retryAfterSeconds: RETRY_AFTER_SECONDS });

/** `Pool(2)` Chromium capture: 2x card PNGs and crimson mark crops; `offline` until a launch succeeds. */
export const makeCaptureService = (options: CaptureServiceOptions = {}): Effect.Effect<CaptureServiceShape> =>
  Effect.gen(function* () {
    const launch = options.launch ?? launchPlaywright;
    const pool = yield* Semaphore.make(POOL_SIZE);
    let renderer: Promise<PageRenderer> | null = null;
    let offline = false;
    let inFlight = 0;

    const acquireRenderer = (): Promise<PageRenderer> => {
      renderer ??= launch().then(
        (ready) => {
          offline = false;
          return ready;
        },
        (error: unknown) => {
          offline = true;
          renderer = null;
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
