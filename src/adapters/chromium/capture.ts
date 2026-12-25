import { Effect, Layer, Semaphore } from "effect";
import type { CaptureStatus } from "../../domain/api.ts";
import { FULL_SNAPSHOT_SCALE } from "../../domain/snapshot-scale.ts";
import { CaptureService, type CaptureServiceShape } from "../../ports/capture.ts";
import { UnavailableError } from "../../ports/errors.ts";
import { canvasSvg } from "./canvas-shot.ts";
import { type PageRenderer, EMPTY_ORIGINS, launchPlaywright, POOL_SIZE } from "./page-renderer.ts";
import {
  type RenderJob,
  cardJob,
  layoutJob,
  markCropJob,
  sceneSize,
  sceneJob,
  DEVICE_SCALE_FACTOR,
} from "./mark-crop.ts";

const RETRY_AFTER_SECONDS = 10;

interface CaptureServiceOptions {
  readonly launch?: (onExit: () => void) => Promise<PageRenderer>;
  readonly allowedOrigins?: ReadonlySet<string>;
  readonly assetsDir?: string;
}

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
    const withRenderer = <A>(run: (ready: PageRenderer) => Promise<A>): Effect.Effect<A, UnavailableError> =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          inFlight += 1;
        }),
        () =>
          Effect.tryPromise({ try: acquireRenderer, catch: unavailable("chromium capture is offline") }).pipe(
            Effect.flatMap((ready) =>
              Effect.tryPromise({
                try: () => run(ready),
                catch: unavailable("chromium capture failed"),
              }),
            ),
          ),
        () =>
          Effect.sync(() => {
            inFlight -= 1;
          }),
      ).pipe(pool.withPermits(1));

    const render = (prepare: () => RenderJob | Promise<RenderJob>) =>
      withRenderer(async (ready) => ready.render(await prepare()));

    const status = (): CaptureStatus => {
      if (offline) return "offline";
      return inFlight >= POOL_SIZE ? "busy" : "ready";
    };

    return {
      status: () => Effect.sync(status),
      renderCard: (card, palette, scale = FULL_SNAPSHOT_SCALE) => render(() => cardJob(card, palette, scale)),
      renderMarkCrop: (mark, board) => render(() => markCropJob(mark, board)),
      inspectLayout: (card, palette, options) =>
        withRenderer(async (ready) => ready.inspect(await layoutJob(card, palette, options.width), options)),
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
    } satisfies CaptureServiceShape;
  });

export const CaptureServiceLayer = (options: CaptureServiceOptions = {}): Layer.Layer<CaptureService> =>
  Layer.effect(CaptureService, makeCaptureService(options));
