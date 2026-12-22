import { Context, type Effect } from "effect";
import type { CanvasShot, CaptureStatus } from "../domain/api.ts";
import type { Bounds } from "../domain/geo.ts";
import type { BoardState, CardRecord, MarkRecord, Palette, TweetId } from "../domain/board.ts";
import type { UnavailableError } from "./errors.ts";

export interface XSnapshotImage {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

export interface CaptureServiceShape {
  readonly status: () => Effect.Effect<CaptureStatus>;
  readonly renderCard: (card: CardRecord, palette: Palette) => Effect.Effect<Uint8Array, UnavailableError>;
  readonly renderCanvas: (board: BoardState, bounds: Bounds) => Effect.Effect<CanvasShot, UnavailableError>;
  readonly renderMarkCrop: (mark: MarkRecord, board: BoardState) => Effect.Effect<Uint8Array, UnavailableError>;
  readonly captureXPost: (id: TweetId, url: string, palette: Palette) => Effect.Effect<XSnapshotImage | null>;
}

export class CaptureService extends Context.Service<CaptureService, CaptureServiceShape>()(
  "draugh/ports/capture/CaptureService",
) {}
