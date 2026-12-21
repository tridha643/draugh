import { Context, type Effect } from "effect";
import type { CanvasShot, CaptureStatus } from "../domain/api.ts";
import type { Bounds } from "../domain/canvas.ts";
import type { BoardState, CardRecord, MarkRecord, Palette, TweetId } from "../domain/board.ts";
import type { UnavailableError } from "./errors.ts";

/** A 2x X.com screenshot saved as a board asset; `width`/`height` are CSS px. */
export interface XSnapshotImage {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

/** Chromium `Pool(2)` renderer: 2x PNG level-of-detail tiles and crimson mark crops. */
export interface CaptureServiceShape {
  readonly status: () => Effect.Effect<CaptureStatus>;
  readonly renderCard: (card: CardRecord, palette: Palette) => Effect.Effect<Uint8Array, UnavailableError>;
  readonly renderCanvas: (board: BoardState, bounds: Bounds) => Effect.Effect<CanvasShot, UnavailableError>;
  readonly renderMarkCrop: (mark: MarkRecord, board: BoardState) => Effect.Effect<Uint8Array, UnavailableError>;
  /** Signed-in X.com tweet shot saved as `/a/x-<id>.png`; `null` when no X profile is configured or capture fails. */
  readonly captureXPost: (id: TweetId, url: string, palette: Palette) => Effect.Effect<XSnapshotImage | null>;
}

export class CaptureService extends Context.Service<CaptureService, CaptureServiceShape>()(
  "draugh/ports/capture/CaptureService",
) {}
