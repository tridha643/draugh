import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import type { Palette } from "../types";

/** Classic 8×8 ordered-dither threshold matrix (values 0–63). */
export const BAYER8: readonly number[] = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

const BLOCK_PX = 2;
/**
 * Seamlessly periodic tile dimensions in 2px Bayer blocks:
 * - Both 384 (48×8) and 592 (74×8) are exact multiples of 8, so the 8×8 Bayer threshold tiles seamlessly.
 * - Wave vector (nx=-2 / 384, ny=1 / 592) has angle atan2(1/592, -2/384) = 162.03° and wavelength 365.3px (~360px).
 */
const TILE_COLS = 384;
const TILE_ROWS = 592;
const TILE_CSS_W = TILE_COLS * BLOCK_PX;
const TILE_CSS_H = TILE_ROWS * BLOCK_PX;
const FREQ_X = (-2 * Math.PI * 2) / TILE_COLS;
const FREQ_Y = (2 * Math.PI * 1) / TILE_ROWS;
const MAX_DENSITY = 0.42;

/** Known tri-site --dither RGB values per palette (avoids forced getComputedStyle on palette switch). */
const PALETTE_DITHER_RGB: Record<Palette, readonly [number, number, number]> = {
  night: [152, 160, 255], // #98a0ff
  black: [161, 161, 170], // #a1a1aa
  light: [82, 82, 91], // #52525b
};

const tileCache = new Map<Palette, string>();

function renderTileCanvas(palette: Palette): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = TILE_COLS;
  canvas.height = TILE_ROWS;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const [r, g, b] = PALETTE_DITHER_RGB[palette];
  const image = ctx.createImageData(TILE_COLS, TILE_ROWS);
  const px = new Uint32Array(image.data.buffer);
  const on = (255 << 24) | (b << 16) | (g << 8) | r;

  for (let j = 0; j < TILE_ROWS; j++) {
    const rowBase = (j & 7) << 3;
    const rowOffset = j * TILE_COLS;
    const phaseY = j * FREQ_Y;
    for (let i = 0; i < TILE_COLS; i++) {
      const density = (0.5 + 0.5 * Math.sin(i * FREQ_X + phaseY)) * MAX_DENSITY;
      const threshold = ((BAYER8[rowBase + (i & 7)] ?? 0) + 0.5) / 64;
      if (density > threshold) px[rowOffset + i] = on;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function buildTileUrlSync(palette: Palette): string {
  const hit = tileCache.get(palette);
  if (hit) return hit;
  const canvas = renderTileCanvas(palette);
  if (!canvas) return "";
  const url = canvas.toDataURL("image/png");
  tileCache.set(palette, url);
  return url;
}

/** Pre-encode off-main-thread via canvas.toBlob so switching Light/Black/Night never blocks INP. */
function warmTileAsync(palette: Palette): void {
  if (tileCache.has(palette)) return;
  const canvas = renderTileCanvas(palette);
  if (!canvas) return;
  if (typeof canvas.toBlob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    canvas.toBlob((blob) => {
      if (blob && !tileCache.has(palette)) tileCache.set(palette, URL.createObjectURL(blob));
    }, "image/png");
  } else {
    tileCache.set(palette, canvas.toDataURL("image/png"));
  }
}

function tileTransform(cam: Camera): string {
  const tx = ((((Math.round(cam.x / BLOCK_PX) * BLOCK_PX) % TILE_CSS_W) + TILE_CSS_W) % TILE_CSS_W) - TILE_CSS_W;
  const ty = ((((Math.round(cam.y / BLOCK_PX) * BLOCK_PX) % TILE_CSS_H) + TILE_CSS_H) % TILE_CSS_H) - TILE_CSS_H;
  return `translate3d(${tx}px, ${ty}px, 0)`;
}

export interface BayerBackgroundHandle {
  syncCamera(cam: Camera): void;
}

interface BayerBackgroundProps {
  readonly initialCamera: Camera;
  readonly viewport: Viewport;
  readonly palette: Palette;
}

/**
 * GPU-composited 162° diagonal sine-wave halftone rendered once per palette into a seamlessly
 * tileable 8×8 Bayer offscreen texture and translated on the compositor thread during pan/zoom.
 */
export const BayerBackground = memo(
  forwardRef<BayerBackgroundHandle, BayerBackgroundProps>(function BayerBackground({ initialCamera, viewport, palette }, ref): ReactElement {
    const divRef = useRef<HTMLDivElement>(null);
    const camRef = useRef(initialCamera);

    useImperativeHandle(
      ref,
      () => ({
        syncCamera(cam: Camera) {
          camRef.current = cam;
          const el = divRef.current;
          if (el) el.style.transform = tileTransform(cam);
        },
      }),
      [],
    );

    const tileUrl = useMemo(() => buildTileUrlSync(palette), [palette]);

    // Pre-warm the remaining palettes off the main thread right after first paint so palette switches hit cache at 0ms.
    useEffect(() => {
      const id = setTimeout(() => {
        warmTileAsync("light");
        warmTileAsync("black");
        warmTileAsync("night");
      }, 60);
      return () => clearTimeout(id);
    }, []);

    return (
      <div
        ref={divRef}
        className="bayer"
        aria-hidden="true"
        style={{
          width: viewport.w + TILE_CSS_W * 2,
          height: viewport.h + TILE_CSS_H * 2,
          backgroundImage: tileUrl ? `url("${tileUrl}")` : undefined,
          backgroundSize: `${TILE_CSS_W}px ${TILE_CSS_H}px`,
          transform: tileTransform(camRef.current),
        }}
      />
    );
  }),
);
