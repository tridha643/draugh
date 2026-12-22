import type { Bounds, Point } from "./geo.ts";
import type { CanvasFrame } from "./canvas-shapes.ts";
import type { CardRecord } from "./board.ts";
import { centerOfBounds } from "./canvas.ts";

const contains = (f: Bounds, p: Point): boolean => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;

export const enclosingFrames = (frames: ReadonlyArray<CanvasFrame>, bounds: Bounds) => {
  const center = centerOfBounds(bounds);
  return frames.filter((frame) => contains(frame, center));
};

export const frameContents = (
  frames: ReadonlyArray<CanvasFrame>,
  cards: ReadonlyArray<Pick<CardRecord, "id" | "frame">>,
  ink: ReadonlyArray<{ readonly id: string; readonly bounds: Bounds }>,
) => {
  const cardCenters = cards.map((c) => ({ id: c.id, center: centerOfBounds(c.frame) }));
  const shapeCenters = ink.map((s) => ({ id: s.id, center: centerOfBounds(s.bounds) }));
  return frames.map((frame) => ({
    ...frame,
    cardIds: cardCenters.filter((c) => contains(frame, c.center)).map((c) => c.id),
    shapeIds: shapeCenters.filter((s) => contains(frame, s.center)).map((s) => s.id),
  }));
};
