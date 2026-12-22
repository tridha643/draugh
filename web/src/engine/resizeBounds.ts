import type { Bounds } from "../../../src/domain/geo";
import { boundsCenter } from "./planeGeometry";
import type { RigItem, RigShape, RigTextShape } from "./rigShapes";
import type { BoxHandle } from "./rigHandles";

export const MIN_SHAPE_SIZE = 24;
export const MIN_TEXT_SIZE = 10;
export const MAX_TEXT_SIZE = 160;
export const MIN_CARD_W = 160;
export const MIN_CARD_H = 120;
export const MIN_IMAGE_W = 64;
export const MIN_IMAGE_H = 48;

export function clampTextSize(size: number): number {
  const clamped = Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, size));
  return Math.round(clamped * 10) / 10;
}

export interface RigModifiers {
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

export function resizeBounds(
  start: Bounds,
  handle: BoxHandle,
  dx: number,
  dy: number,
  modifiers: RigModifiers = {},
  min: { w: number; h: number } = { w: 0, h: 0 },
): Bounds {
  const movesWest = handle.includes("w");
  const movesEast = handle.includes("e");
  const movesNorth = handle.startsWith("n");
  const movesSouth = handle.startsWith("s");
  const multiplier = modifiers.altKey ? 2 : 1;

  let width = start.w + signedAxisDelta(dx, movesEast, movesWest, multiplier);
  let height = start.h + signedAxisDelta(dy, movesSouth, movesNorth, multiplier);

  if (modifiers.shiftKey && handle.length === 2 && start.w > 0 && start.h > 0) {
    const scaleX = width / start.w;
    const scaleY = height / start.h;
    const dominantScale = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
    const lockedScale = Math.max(dominantScale, min.w / start.w, min.h / start.h);
    width = start.w * lockedScale;
    height = start.h * lockedScale;
  } else {
    width = Math.max(width, min.w);
    height = Math.max(height, min.h);
  }

  const center = boundsCenter(start);
  const x = resolveAnchoredOrigin(
    start.x,
    start.w,
    width,
    center.x,
    movesWest,
    Boolean(modifiers.altKey),
  );
  const y = resolveAnchoredOrigin(
    start.y,
    start.h,
    height,
    center.y,
    movesNorth,
    Boolean(modifiers.altKey),
  );
  return { x, y, w: width, h: height };
}

export function locksAspect(
  cards: readonly RigItem[],
  shapes: readonly RigShape[],
  shiftKey = false,
): boolean {
  const isLoneImage = shapes.length === 0 && cards.length === 1 && cards[0]?.kind === "image";
  const isLoneText = cards.length === 0 && shapes.length === 1 && shapes[0]?.kind === "text";
  return isLoneImage || isLoneText ? !shiftKey : shiftKey;
}

function signedAxisDelta(
  delta: number,
  movesPositive: boolean,
  movesNegative: boolean,
  multiplier: number,
): number {
  if (movesPositive) return delta * multiplier;
  if (movesNegative) return -delta * multiplier;
  return 0;
}

function resolveAnchoredOrigin(
  startOrigin: number,
  startSize: number,
  nextSize: number,
  centerCoordinate: number,
  movesStartEdge: boolean,
  centered: boolean,
): number {
  if (centered) return centerCoordinate - nextSize / 2;
  if (movesStartEdge) return startOrigin + startSize - nextSize;
  return startOrigin;
}

export function axisScaleForHandle(handle: BoxHandle, scaleX: number, scaleY: number): number {
  if (handle === "e" || handle === "w") return scaleX;
  if (handle === "n" || handle === "s") return scaleY;
  return Math.sqrt(scaleX * scaleY);
}

function minimumBox(start: Bounds, cards: readonly RigItem[]): { w: number; h: number } {
  let minScaleX = MIN_SHAPE_SIZE / Math.max(start.w, 1);
  let minScaleY = MIN_SHAPE_SIZE / Math.max(start.h, 1);
  for (const card of cards) {
    const isImage = card.kind === "image";
    minScaleX = Math.max(minScaleX, (isImage ? MIN_IMAGE_W : MIN_CARD_W) / Math.max(card.frame.w, 1));
    minScaleY = Math.max(minScaleY, (isImage ? MIN_IMAGE_H : MIN_CARD_H) / Math.max(card.frame.h, 1));
  }
  return { w: start.w * Math.min(1, minScaleX), h: start.h * Math.min(1, minScaleY) };
}

export function minimumResizeBox(
  start: Bounds,
  selectedCards: readonly RigItem[],
  loneText: RigTextShape | null,
): { w: number; h: number } {
  if (loneText && loneText.size > 0) {
    const minTextScale = Math.min(1, MIN_TEXT_SIZE / loneText.size);
    return { w: start.w * minTextScale, h: start.h * minTextScale };
  }
  return minimumBox(start, selectedCards);
}

export function scaleLoneTextBounds(
  start: Bounds,
  textShape: RigTextShape,
  handle: BoxHandle,
  rawBounds: Bounds,
  altKey: boolean,
): { readonly bounds: Bounds; readonly scale: number } {
  const scaleX = start.w > 0 ? rawBounds.w / start.w : 1;
  const scaleY = start.h > 0 ? rawBounds.h / start.h : 1;
  const rawScale = axisScaleForHandle(handle, scaleX, scaleY);
  const clampedSize = clampTextSize(textShape.size * rawScale);
  const scale = textShape.size > 0 ? clampedSize / textShape.size : 1;
  const width = start.w * scale;
  const height = start.h * scale;
  const center = boundsCenter(start);
  const movesWest = handle.includes("w");
  const movesEast = handle.includes("e");
  const movesNorth = handle.startsWith("n");
  const movesSouth = handle.startsWith("s");

  const x = resolveAnchoredOrigin(
    start.x,
    start.w,
    width,
    center.x,
    movesWest,
    altKey || (!movesWest && !movesEast),
  );
  const y = resolveAnchoredOrigin(
    start.y,
    start.h,
    height,
    center.y,
    movesNorth,
    altKey || (!movesNorth && !movesSouth),
  );
  return { bounds: { x, y, w: width, h: height }, scale };
}
