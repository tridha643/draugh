import { Context, type Effect } from "effect";
import type { CanvasShot, CaptureStatus } from "../domain/api.ts";
import type { LayoutOptions, LayoutCapture } from "../domain/card-layout.ts";
import type { Bounds } from "../domain/geo.ts";
import type { BoardState, CardRecord, Palette } from "../domain/board.ts";
import type { MarkRecord } from "../domain/mark-record.ts";
import type { SnapshotScale } from "../domain/snapshot-scale.ts";
import type { UnavailableError } from "./errors.ts";

export interface CaptureServiceShape {
  readonly status: () => Effect.Effect<CaptureStatus>;
  readonly renderCard: (
    card: CardRecord,
    palette: Palette,
    scale?: SnapshotScale,
  ) => Effect.Effect<Uint8Array, UnavailableError>;
  readonly inspectLayout: (
    card: CardRecord,
    palette: Palette,
    options: LayoutOptions,
  ) => Effect.Effect<LayoutCapture, UnavailableError>;
  readonly renderCanvas: (board: BoardState, bounds: Bounds) => Effect.Effect<CanvasShot, UnavailableError>;
  readonly renderMarkCrop: (mark: MarkRecord, board: BoardState) => Effect.Effect<Uint8Array, UnavailableError>;
}

export class CaptureService extends Context.Service<CaptureService, CaptureServiceShape>()(
  "draugh/ports/capture/CaptureService",
) {}
