import { Context, type Effect } from "effect";
import type { CaptureStatus } from "../domain/api.ts";
import type { CardRecord, MarkRecord, Palette } from "../domain/board.ts";
import type { UnavailableError } from "./errors.ts";

/** Chromium `Pool(2)` renderer: 2x PNG level-of-detail tiles and crimson mark crops. */
export interface CaptureServiceShape {
  readonly status: () => Effect.Effect<CaptureStatus>;
  readonly renderCard: (card: CardRecord, palette: Palette) => Effect.Effect<Uint8Array, UnavailableError>;
  readonly renderMarkCrop: (
    mark: MarkRecord,
    card: CardRecord | null,
    palette: Palette,
  ) => Effect.Effect<Uint8Array, UnavailableError>;
}

export class CaptureService extends Context.Service<CaptureService, CaptureServiceShape>()(
  "desk/ports/capture/CaptureService",
) {}
