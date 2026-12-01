import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import type { Palette } from "../types";

/** Classic 8×8 ordered-dither threshold matrix (values 0–63). */
export const BAYER8: readonly number[] = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

const BLOCK_PX = 2;
/**
 * Seamlessly periodic static fallback tile dimensions in 2px Bayer blocks:
 * - Both 384 (48×8) and 592 (74×8) are exact multiples of 8, so the 8×8 Bayer threshold tiles seamlessly.
 * - Wave vector (nx=-2 / 384, ny=1 / 592) has angle atan2(1/592, -2/384) = 162.03° and wavelength 365.3px.
 */
const TILE_COLS = 384;
const TILE_ROWS = 592;
const TILE_CSS_W = TILE_COLS * BLOCK_PX;
const TILE_CSS_H = TILE_ROWS * BLOCK_PX;
const FREQ_X = (-2 * Math.PI * 2) / TILE_COLS;
const FREQ_Y = (2 * Math.PI * 1) / TILE_ROWS;
const MAX_DENSITY = 0.42;

const MAX_RIPPLES = 8;
const RIPPLE_MIN_DIST = 26;
const RIPPLE_MIN_MS = 68;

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

// ── Composio Bayer-8 WebGL Shader (162° SineWave Drift + Interactive CursorRipples) ──

const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
uniform vec2 u_resolution;
uniform float u_dpr;
uniform float u_time;
uniform vec3 u_camera;
uniform vec3 u_color;
uniform sampler2D u_bayer;
uniform vec4 u_ripples[${MAX_RIPPLES}];

void main() {
  vec2 cssPos = vec2(gl_FragCoord.x / u_dpr, u_resolution.y - (gl_FragCoord.y / u_dpr));
  vec2 blockIdx = floor(cssPos / 2.0);
  vec2 blockCss = blockIdx * 2.0;

  // Camera-synced world coordinates (pan + zoom aware)
  vec2 worldPos = (blockCss - u_camera.xy) / max(u_camera.z, 0.15);

  // Primary 162° diagonal SineWave gently drifting (Composio cli-shader angle)
  const vec2 dir1 = vec2(-0.9510565, 0.3090170);
  const vec2 dir2 = vec2(0.3090170, 0.9510565);
  float w1 = 0.5 + 0.5 * sin(dot(worldPos, dir1) * 0.0172 - u_time * 0.42);
  float w2 = 0.5 + 0.5 * sin(dot(worldPos, dir2) * 0.0108 + u_time * 0.24);
  float density = (w1 * 0.80 + w2 * 0.20) * 0.42;

  // Interactive CursorRipples radiating in world space with soft decay
  float rippleSum = 0.0;
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    vec4 rp = u_ripples[i];
    float age = u_time - rp.z;
    if (rp.w > 0.0 && age > 0.0 && age < 1.65) {
      float dist = length(worldPos - rp.xy);
      float radius = age * 210.0;
      float band = exp(-pow((dist - radius) / 38.0, 2.0));
      float wave = 0.5 + 0.5 * cos((dist - radius) * 0.11);
      float decay = exp(-age * 2.15) * rp.w;
      rippleSum += band * (0.6 + 0.4 * wave) * decay;
    }
  }
  density = clamp(density + rippleSum * 0.34, 0.0, 0.92);

  // Exact 8×8 Bayer ordered-dither lookup
  float threshold = texture2D(u_bayer, (mod(blockIdx, 8.0) + 0.5) / 8.0).r;
  float lit = step(threshold, density);
  gl_FragColor = vec4(u_color, lit);
}
`;

interface GlDitherRuntime {
  readonly draw: (nowSec: number, cam: Camera, palette: Palette) => void;
  readonly resize: (w: number, h: number) => void;
  readonly pushRipple: (worldX: number, worldY: number, nowSec: number, strength: number) => void;
  readonly dispose: () => void;
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function initGlDither(canvas: HTMLCanvasElement): GlDitherRuntime | null {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
  if (!gl) return null;

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) return null;

  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  gl.useProgram(prog);

  // Fullscreen triangle strip
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  // Upload 8×8 Bayer threshold matrix as a LUMINANCE NEAREST texture
  const bayerTex = gl.createTexture();
  const bayerBytes = new Uint8Array(64);
  for (let i = 0; i < 64; i++) bayerBytes[i] = Math.round((((BAYER8[i] ?? 0) + 0.5) / 64) * 255);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, bayerTex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 8, 8, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, bayerBytes);

  const uRes = gl.getUniformLocation(prog, "u_resolution");
  const uDpr = gl.getUniformLocation(prog, "u_dpr");
  const uTime = gl.getUniformLocation(prog, "u_time");
  const uCam = gl.getUniformLocation(prog, "u_camera");
  const uColor = gl.getUniformLocation(prog, "u_color");
  const uBayer = gl.getUniformLocation(prog, "u_bayer");
  const uRipples = gl.getUniformLocation(prog, "u_ripples[0]");
  gl.uniform1i(uBayer, 0);

  const ripples = new Float32Array(MAX_RIPPLES * 4);
  let rippleHead = 0;
  let curW = 0;
  let curH = 0;
  let curDpr = 1;

  const resize = (w: number, h: number): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    curW = w;
    curH = h;
    curDpr = dpr;
    gl.viewport(0, 0, pw, ph);
    gl.uniform2f(uRes, curW, curH);
    gl.uniform1f(uDpr, curDpr);
  };

  const pushRipple = (worldX: number, worldY: number, nowSec: number, strength: number): void => {
    const base = rippleHead * 4;
    ripples[base] = worldX;
    ripples[base + 1] = worldY;
    ripples[base + 2] = nowSec;
    ripples[base + 3] = strength;
    rippleHead = (rippleHead + 1) % MAX_RIPPLES;
  };

  const draw = (nowSec: number, cam: Camera, palette: Palette): void => {
    const [r, g, b] = PALETTE_DITHER_RGB[palette];
    gl.uniform1f(uTime, nowSec);
    gl.uniform3f(uCam, cam.x, cam.y, cam.z);
    gl.uniform3f(uColor, r / 255, g / 255, b / 255);
    gl.uniform4fv(uRipples, ripples);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const dispose = (): void => {
    gl.deleteTexture(bayerTex);
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  };

  return { draw, resize, pushRipple, dispose };
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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
 * Composio-style idle-deferred Bayer-8 dither motion floor:
 * - Instant 0ms static GPU-tiled 162° Bayer-8 fallback on first paint (and under prefers-reduced-motion).
 * - Upgrades on idle to a single-pass WebGL 8×8 Bayer fragment shader with gentle 162° SineWave drift
 *   and interactive world-space CursorRipples synced imperatively to camera pan/zoom with zero React commits.
 */
export const BayerBackground = memo(
  forwardRef<BayerBackgroundHandle, BayerBackgroundProps>(function BayerBackground({ initialCamera, viewport, palette }, ref): ReactElement {
    const divRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const camRef = useRef(initialCamera);
    const paletteRef = useRef(palette);
    paletteRef.current = palette;
    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const glRef = useRef<GlDitherRuntime | null>(null);
    const [glReady, setGlReady] = useState(false);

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

    // Pre-warm remaining static fallback tiles off the main thread for instant palette switches.
    useEffect(() => {
      const id = setTimeout(() => {
        warmTileAsync("light");
        warmTileAsync("black");
        warmTileAsync("night");
      }, 60);
      return () => clearTimeout(id);
    }, []);

    // Keep WebGL viewport sized without recreating context.
    useEffect(() => {
      glRef.current?.resize(viewport.w, viewport.h);
    }, [viewport.w, viewport.h]);

    // Idle-deferred WebGL Bayer-8 SineWave + CursorRipples upgrade (pauses on hidden tab or reduced motion).
    useEffect(() => {
      if (typeof window === "undefined" || prefersReducedMotion()) return;
      const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
      let alive = true;
      let rafId = 0;
      let idleId = 0;
      let lastRippleX = -9999;
      let lastRippleY = -9999;
      let lastRippleMs = 0;
      const startMs = performance.now();

      const emitRipple = (clientX: number, clientY: number, strength: number, force = false): void => {
        const rt = glRef.current;
        if (!rt) return;
        const now = performance.now();
        if (!force && now - lastRippleMs < RIPPLE_MIN_MS) return;
        const dx = clientX - lastRippleX;
        const dy = clientY - lastRippleY;
        if (!force && dx * dx + dy * dy < RIPPLE_MIN_DIST * RIPPLE_MIN_DIST) return;
        lastRippleX = clientX;
        lastRippleY = clientY;
        lastRippleMs = now;
        const cam = camRef.current;
        const wx = (clientX - cam.x) / Math.max(cam.z, 0.15);
        const wy = (clientY - cam.y) / Math.max(cam.z, 0.15);
        rt.pushRipple(wx, wy, (now - startMs) * 0.001, strength);
      };

      const onMove = (e: PointerEvent): void => emitRipple(e.clientX, e.clientY, 0.72, false);
      const onDown = (e: PointerEvent): void => emitRipple(e.clientX, e.clientY, 1.0, true);

      const tick = (): void => {
        if (!alive) return;
        const rt = glRef.current;
        if (!rt || document.hidden || mq?.matches) {
          rafId = 0;
          if (mq?.matches) setGlReady(false);
          return;
        }
        rt.draw((performance.now() - startMs) * 0.001, camRef.current, paletteRef.current);
        rafId = requestAnimationFrame(tick);
      };

      const startLoop = (): void => {
        if (alive && glRef.current && !rafId && !document.hidden && !mq?.matches) {
          rafId = requestAnimationFrame(tick);
        }
      };

      const onVisibility = (): void => {
        if (!document.hidden && !mq?.matches) startLoop();
      };

      const onMotionChange = (): void => {
        if (mq?.matches) {
          if (rafId) cancelAnimationFrame(rafId);
          rafId = 0;
          setGlReady(false);
        } else if (glRef.current) {
          setGlReady(true);
          startLoop();
        }
      };

      const mountGl = (): void => {
        if (!alive || mq?.matches) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rt = initGlDither(canvas);
        if (!rt) return;
        glRef.current = rt;
        rt.resize(viewportRef.current.w, viewportRef.current.h);
        rt.draw((performance.now() - startMs) * 0.001, camRef.current, paletteRef.current);
        setGlReady(true);
        startLoop();
        window.addEventListener("pointermove", onMove, { passive: true });
        window.addEventListener("pointerdown", onDown, { passive: true });
        document.addEventListener("visibilitychange", onVisibility);
        mq?.addEventListener("change", onMotionChange);
      };

      const ric = window.requestIdleCallback as ((cb: () => void, opts?: { timeout: number }) => number) | undefined;
      if (typeof ric === "function") {
        idleId = ric(mountGl, { timeout: 140 });
      } else {
        idleId = window.setTimeout(mountGl, 80);
      }

      return () => {
        alive = false;
        if (rafId) cancelAnimationFrame(rafId);
        if (typeof ric === "function" && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(idleId);
        } else {
          clearTimeout(idleId);
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerdown", onDown);
        document.removeEventListener("visibilitychange", onVisibility);
        mq?.removeEventListener("change", onMotionChange);
        glRef.current?.dispose();
        glRef.current = null;
      };
    }, []);

    return (
      <>
        <div
          ref={divRef}
          className={`bayer${glReady ? " bayer--hidden" : ""}`}
          aria-hidden="true"
          style={{
            width: viewport.w + TILE_CSS_W * 2,
            height: viewport.h + TILE_CSS_H * 2,
            backgroundImage: tileUrl ? `url("${tileUrl}")` : undefined,
            backgroundSize: `${TILE_CSS_W}px ${TILE_CSS_H}px`,
            transform: tileTransform(camRef.current),
          }}
        />
        <canvas
          ref={canvasRef}
          className={`bayer-gl${glReady ? " bayer-gl--ready" : ""}`}
          aria-hidden="true"
          style={{ width: viewport.w, height: viewport.h }}
        />
      </>
    );
  }),
);
