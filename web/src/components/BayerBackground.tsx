import { useEffect, useRef, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import type { Palette } from "../types";

/** Classic 8×8 ordered-dither threshold matrix (values 0–63). */
export const BAYER8: readonly number[] = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

const BLOCK_PX = 2;
const ANGLE_RAD = (162 * Math.PI) / 180;
const DIR_X = Math.cos(ANGLE_RAD);
const DIR_Y = Math.sin(ANGLE_RAD);
const WAVELENGTH = 360;
const MAX_DENSITY = 0.42;

function parseRgb(color: string): [number, number, number] {
  const hex = color.trim().replace("#", "");
  const full = hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex;
  const n = Number.parseInt(full, 16);
  return Number.isNaN(n) ? [128, 128, 128] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function paint(canvas: HTMLCanvasElement, cam: Camera, viewport: Viewport): void {
  const cols = Math.ceil(viewport.w / BLOCK_PX);
  const rows = Math.ceil(viewport.h / BLOCK_PX);
  if (cols <= 0 || rows <= 0) return;
  if (canvas.width !== cols || canvas.height !== rows) {
    canvas.width = cols;
    canvas.height = rows;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const [r, g, b] = parseRgb(getComputedStyle(canvas).getPropertyValue("--dither"));
  const image = ctx.createImageData(cols, rows);
  const px = new Uint32Array(image.data.buffer);
  const on = (255 << 24) | (b << 16) | (g << 8) | r;
  // Bayer cells and the sine phase are anchored to the world so the halftone pans and zooms with the camera.
  const offX = Math.floor(-cam.x / BLOCK_PX);
  const offY = Math.floor(-cam.y / BLOCK_PX);
  const k = (2 * Math.PI) / WAVELENGTH;
  const stepPhase = (BLOCK_PX / cam.z) * k;
  for (let j = 0; j < rows; j++) {
    const wy = (j * BLOCK_PX - cam.y) / cam.z;
    const rowBase = (((j + offY) & 7) << 3) as number;
    let phase = ((-cam.x / cam.z) * DIR_X + wy * DIR_Y) * k;
    for (let i = 0; i < cols; i++) {
      const density = (0.5 + 0.5 * Math.sin(phase)) * MAX_DENSITY;
      const threshold = ((BAYER8[rowBase + ((i + offX) & 7)] ?? 0) + 0.5) / 64;
      if (density > threshold) px[j * cols + i] = on;
      phase += stepPhase * DIR_X;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/** Camera-synced 162° diagonal sine-wave halftone rendered through an 8×8 Bayer matrix in 2px blocks. */
export function BayerBackground({ camera, viewport, palette }: { readonly camera: Camera; readonly viewport: Viewport; readonly palette: Palette }): ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const id = requestAnimationFrame(() => paint(canvas, camera, viewport));
    return () => cancelAnimationFrame(id);
  }, [camera, viewport, palette]);
  return (
    <canvas
      ref={ref}
      className="bayer"
      aria-hidden="true"
      style={{ width: Math.ceil(viewport.w / BLOCK_PX) * BLOCK_PX, height: Math.ceil(viewport.h / BLOCK_PX) * BLOCK_PX }}
    />
  );
}
