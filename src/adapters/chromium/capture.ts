import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Duration, Effect, Layer, Semaphore } from "effect";
import type { CaptureStatus } from "../../domain/api.ts";
import type { Palette } from "../../domain/board.ts";
import type { TweetId } from "../../domain/tweet-ref.ts";
import { CaptureService, type CaptureServiceShape, type XSnapshotImage } from "../../ports/capture.ts";
import { UnavailableError } from "../../ports/errors.ts";
import { canvasSvg } from "./canvas-shot.ts";
import { shootXPost, type XShot } from "./x-snapshot.ts";
import { type PageRenderer, EMPTY_ORIGINS, launchPlaywright, POOL_SIZE, viewportSize } from "./page-renderer.ts";
import { type RenderJob, cardMarkup, markCropJob, sceneSize, sceneJob, DEVICE_SCALE_FACTOR } from "./mark-crop.ts";

const RETRY_AFTER_SECONDS = 10;
const X_CAPTURE_BUDGET = Duration.seconds(30);

interface CaptureServiceOptions {
  readonly launch?: (onExit: () => void) => Promise<PageRenderer>;
  readonly allowedOrigins?: ReadonlySet<string>;
  readonly xProfileDir?: string | null;
  readonly assetsDir?: string;
  readonly shootX?: (profileDir: string, url: string, palette: Palette) => Promise<XShot>;
}

const saveXShot = async (assetsDir: string, id: TweetId, shot: XShot): Promise<XSnapshotImage> => {
  const name = `x-${id}.png`;
  await mkdir(assetsDir, { recursive: true });
  await writeFile(join(assetsDir, name), shot.png);
  return { url: `/a/${name}`, width: shot.width, height: shot.height };
};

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

const unavailable = (message: string) => () =>
  new UnavailableError({ message, retryAfterSeconds: RETRY_AFTER_SECONDS });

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

    // why: prepare the document inside the pool, so highlighting and image jobs share its limit.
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
