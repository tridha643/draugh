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

/** Cursor wave: radius, density lift, and how long it takes to fade out once the cursor rests. */
const CURSOR_RADIUS_PX = 140;
const CURSOR_DENSITY = 0.11;
const CURSOR_FADE_IN_MS = 120;
const CURSOR_FADE_OUT_MS = 350;
const CURSOR_REST_MS = 60;
/** Palette transition: one ring radiating from the clicked dot. */
const PALETTE_WAVE_MS = 220;
/** Idle ambient drift runs at ~24fps; cursor wake, camera motion and the palette ring run at display rate. */
const AMBIENT_FRAME_MS = 42;
/** Display-rate window after each camera sync (pan / zoom). */
const CAMERA_HOT_MS = 220;
/** Surfaces the floor wave never shows under. */
const OFF_FLOOR = ".card, .rig-handle, .dock, .dock-anchor, .dive, .rig-toolbar, .rig-tb, .view-controls, .palette-switcher, .minimap, .overflow-menu, .mark-note, .toast, [role='dialog']";
const BLUE_SOFT_RGB: readonly [number, number, number] = [152, 160, 255];

/** Known tri-site --dither RGB values per palette (avoids forced getComputedStyle on palette switch). */
const PALETTE_DITHER_RGB: Record<Palette, readonly [number, number, number]> = {
  night: [152, 160, 255], // #98a0ff
  black: [161, 161, 170], // #a1a1aa
  light: [82, 82, 91], // #52525b
  peach: [199, 153, 115], // #c79973 warm terracotta-peach halftone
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

// ── Bayer-8 WebGL floor: glacial 162° drift, cursor-following wake, palette ring ──
// The 162° wave drifts at u_time * 0.14 with soft low-contrast breathing, like drafting light. Idle
// frames are throttled to ~24fps; the loop pauses entirely when the tab is hidden or motion is reduced.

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
uniform vec3 u_camera;
uniform vec3 u_color;
uniform vec3 u_crest;
uniform sampler2D u_bayer;
uniform vec2 u_cursor;
uniform vec2 u_cursorVel;
uniform float u_cursorAlpha;
uniform vec2 u_waveOrigin;
uniform float u_waveProgress;
uniform float u_waveReach;
uniform float u_time;

void main() {
  vec2 cssPos = vec2(gl_FragCoord.x / u_dpr, u_resolution.y - (gl_FragCoord.y / u_dpr));
  vec2 blockIdx = floor(cssPos / 2.0);
  vec2 blockCss = blockIdx * 2.0;
  vec2 worldPos = (blockCss - u_camera.xy) / max(u_camera.z, 0.15);

  // Glacial 162° drafting-floor drift (camera-synced): the crest travels slowly along dir1 while a
  // much slower cross-swell breathes the contrast by about ±8%.
  const vec2 dir1 = vec2(-0.9510565, 0.3090170);
  const vec2 dir2 = vec2(0.3090170, 0.9510565);
  float t = u_time * 0.14;
  float w1 = 0.5 + 0.5 * sin(dot(worldPos, dir1) * 0.0172 - t);
  float w2 = 0.5 + 0.5 * sin(dot(worldPos, dir2) * 0.0108 + t * 0.37);
  float breathe = 0.92 + 0.08 * sin(dot(worldPos, dir1) * 0.0031 + t * 0.5);
  float density = (w1 * 0.80 + w2 * 0.20) * breathe * ${MAX_DENSITY.toFixed(2)};
  float crest = 0.0;

  // Directional cursor wash: an ellipse trailing behind the direction of travel.
  if (u_cursorAlpha > 0.0) {
    vec2 d = blockCss - u_cursor;
    float speed = min(length(u_cursorVel), 40.0);
    vec2 dir = speed > 0.01 ? u_cursorVel / max(length(u_cursorVel), 0.0001) : vec2(0.0);
    float along = dot(d, dir) + speed * 1.2;
    vec2 perp = d - dot(d, dir) * dir;
    float stretch = 1.0 + speed * 0.025;
    float r = ${CURSOR_RADIUS_PX.toFixed(1)};
    float q = (along * along) / (stretch * stretch) + dot(perp, perp);
    float fall = exp(-q / (r * r * 0.5));
    density += ${CURSOR_DENSITY.toFixed(2)} * u_cursorAlpha * fall;
    crest += u_cursorAlpha * exp(-pow((fall - 0.32) / 0.1, 2.0)) * 0.55;
  }

  // One crisp ring radiating from the clicked palette dot.
  if (u_waveProgress >= 0.0 && u_waveProgress < 1.0) {
    float dist = length(blockCss - u_waveOrigin);
    float band = exp(-pow((dist - u_waveProgress * u_waveReach) / 48.0, 2.0));
    float fade = 1.0 - u_waveProgress;
    density += band * 0.24 * fade;
    crest += band * fade;
  }

  density = clamp(density, 0.0, 0.92);
  float threshold = texture2D(u_bayer, (mod(blockIdx, 8.0) + 0.5) / 8.0).r;
  float lit = step(threshold, density);
  gl_FragColor = vec4(mix(u_color, u_crest, clamp(crest, 0.0, 1.0)), lit);
}
`;

interface FloorFrame {
  readonly cam: Camera;
  readonly palette: Palette;
  readonly cursor: readonly [number, number];
  readonly cursorVel: readonly [number, number];
  readonly cursorAlpha: number;
  readonly waveOrigin: readonly [number, number];
  readonly waveProgress: number;
  /** Seconds since the floor mounted. */
  readonly time: number;
}

interface GlDitherRuntime {
  readonly draw: (f: FloorFrame) => void;
  readonly resize: (w: number, h: number) => void;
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

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  // 8×8 Bayer threshold matrix as a LUMINANCE NEAREST texture.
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

  const u = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(prog, name);
  const uRes = u("u_resolution");
  const uDpr = u("u_dpr");
  const uCam = u("u_camera");
  const uColor = u("u_color");
  const uCrest = u("u_crest");
  const uCursor = u("u_cursor");
  const uCursorVel = u("u_cursorVel");
  const uCursorAlpha = u("u_cursorAlpha");
  const uWaveOrigin = u("u_waveOrigin");
  const uWaveProgress = u("u_waveProgress");
  const uWaveReach = u("u_waveReach");
  const uTime = u("u_time");
  gl.uniform1i(u("u_bayer"), 0);
  gl.uniform3f(uCrest, BLUE_SOFT_RGB[0] / 255, BLUE_SOFT_RGB[1] / 255, BLUE_SOFT_RGB[2] / 255);

  const resize = (w: number, h: number): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    gl.viewport(0, 0, pw, ph);
    gl.uniform2f(uRes, w, h);
    gl.uniform1f(uDpr, dpr);
    gl.uniform1f(uWaveReach, Math.hypot(w, h));
  };

  const draw = (f: FloorFrame): void => {
    const [r, g, b] = PALETTE_DITHER_RGB[f.palette];
    gl.uniform3f(uCam, f.cam.x, f.cam.y, f.cam.z);
    gl.uniform3f(uColor, r / 255, g / 255, b / 255);
    gl.uniform2f(uCursor, f.cursor[0], f.cursor[1]);
    gl.uniform2f(uCursorVel, f.cursorVel[0], f.cursorVel[1]);
    gl.uniform1f(uCursorAlpha, f.cursorAlpha);
    gl.uniform2f(uWaveOrigin, f.waveOrigin[0], f.waveOrigin[1]);
    gl.uniform1f(uWaveProgress, f.waveProgress);
    gl.uniform1f(uTime, f.time);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const dispose = (): void => {
    gl.deleteTexture(bayerTex);
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  };

  return { draw, resize, dispose };
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface BayerBackgroundHandle {
  syncCamera(cam: Camera): void;
  /** One palette transition ring from a client-pixel origin (no-op under reduced motion). */
  paletteWave(clientX: number, clientY: number): void;
}

interface BayerBackgroundProps {
  readonly initialCamera: Camera;
  readonly viewport: Viewport;
  readonly palette: Palette;
}

/** True when a pointer event sits over empty drafting floor: inside the canvas, no button held, no chrome or card under it. */
function overEmptyFloor(e: PointerEvent): boolean {
  if (e.buttons !== 0) return false;
  const el = e.target instanceof Element ? e.target : null;
  if (!el?.closest(".canvas") || el.closest(OFF_FLOOR)) return false;
  return !document.querySelector(".canvas[data-gesture]");
}

/**
 * Calm Bayer-8 dither floor:
 * - Instant static GPU-tiled 162° Bayer-8 fallback on first paint (and under prefers-reduced-motion).
 * - Upgrades on idle to a WebGL 8×8 Bayer shader with a glacial ambient 162° drift at ~24fps, ramping to
 *   display rate for the directional cursor wake over empty floor, pan / zoom, and the 220ms palette ring.
 *   No rAF runs while the tab is hidden or motion is reduced.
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
    /** Schedules one frame (and keeps going only while something is animating). Set once GL mounts. */
    const requestFrameRef = useRef<() => void>(() => undefined);
    const waveRef = useRef<{ x: number; y: number; start: number } | null>(null);
    const cameraHotUntilRef = useRef(0);
    const [glReady, setGlReady] = useState(false);

    useImperativeHandle(
      ref,
      () => ({
        syncCamera(cam: Camera) {
          camRef.current = cam;
          const el = divRef.current;
          if (el) el.style.transform = tileTransform(cam);
          cameraHotUntilRef.current = performance.now() + CAMERA_HOT_MS;
          requestFrameRef.current();
        },
        paletteWave(clientX: number, clientY: number) {
          const canvas = canvasRef.current;
          if (!canvas || !glRef.current) return;
          const r = canvas.getBoundingClientRect();
          waveRef.current = { x: clientX - r.left, y: clientY - r.top, start: performance.now() };
          requestFrameRef.current();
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

    useEffect(() => {
      glRef.current?.resize(viewport.w, viewport.h);
      requestFrameRef.current();
    }, [viewport.w, viewport.h]);

    useEffect(() => {
      requestFrameRef.current();
    }, [palette]);

    // Idle-deferred WebGL upgrade; skipped entirely under reduced motion.
    useEffect(() => {
      if (typeof window === "undefined" || prefersReducedMotion()) return;
      const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
      let alive = true;
      let rafId = 0;
      let idleId = 0;
      let frames = 0;
      let lastFrameMs = 0;
      let lastDrawMs = 0;
      const startMs = performance.now();
      let lastMoveMs = -Infinity;
      let onFloor = false;
      let alpha = 0;
      const target: [number, number] = [0, 0];
      const cursor: [number, number] = [0, 0];
      const vel: [number, number] = [0, 0];
      let canvasLeft = 0;
      let canvasTop = 0;

      const frame = (now: number): void => {
        rafId = 0;
        const rt = glRef.current;
        const canvas = canvasRef.current;
        if (!alive || !rt || !canvas || document.hidden || mq?.matches) return;
        const hot = alpha > 0 || waveRef.current !== null || (onFloor && now - lastMoveMs < CURSOR_REST_MS) || now < cameraHotUntilRef.current;
        if (!hot && now - lastDrawMs < AMBIENT_FRAME_MS) {
          rafId = requestAnimationFrame(frame);
          return;
        }
        lastDrawMs = now;
        const dt = lastFrameMs ? Math.min(64, now - lastFrameMs) : 16;
        lastFrameMs = now;

        const px = cursor[0];
        const py = cursor[1];
        cursor[0] += (target[0] - cursor[0]) * 0.35;
        cursor[1] += (target[1] - cursor[1]) * 0.35;
        vel[0] += (cursor[0] - px - vel[0]) * 0.3;
        vel[1] += (cursor[1] - py - vel[1]) * 0.3;
        const moving = onFloor && now - lastMoveMs < CURSOR_REST_MS;
        alpha = moving ? Math.min(1, alpha + dt / CURSOR_FADE_IN_MS) : Math.max(0, alpha - dt / CURSOR_FADE_OUT_MS);

        const wave = waveRef.current;
        let waveProgress = -1;
        if (wave) {
          waveProgress = (now - wave.start) / PALETTE_WAVE_MS;
          if (waveProgress >= 1) {
            waveRef.current = null;
            waveProgress = -1;
          }
        }

        rt.draw({
          cam: camRef.current,
          palette: paletteRef.current,
          cursor,
          cursorVel: vel,
          cursorAlpha: alpha,
          waveOrigin: wave ? [wave.x, wave.y] : [0, 0],
          waveProgress,
          time: (now - startMs) / 1000,
        });
        frames++;
        canvas.dataset.frames = String(frames);
        canvas.dataset.active = hot ? "1" : "0";
        canvas.dataset.ambient = "1";
        rafId = requestAnimationFrame(frame);
      };

      const requestFrame = (): void => {
        if (alive && glRef.current && !rafId && !document.hidden && !mq?.matches) rafId = requestAnimationFrame(frame);
      };

      const syncCanvasRect = (): void => {
        const r = canvasRef.current?.getBoundingClientRect();
        canvasLeft = r?.left ?? 0;
        canvasTop = r?.top ?? 0;
      };

      const onMove = (e: PointerEvent): void => {
        const floor = overEmptyFloor(e);
        if (!floor) {
          if (onFloor) {
            onFloor = false;
            requestFrame();
          }
          return;
        }
        const x = e.clientX - canvasLeft;
        const y = e.clientY - canvasTop;
        if (!onFloor && alpha === 0) {
          cursor[0] = x;
          cursor[1] = y;
          vel[0] = 0;
          vel[1] = 0;
        }
        onFloor = true;
        target[0] = x;
        target[1] = y;
        lastMoveMs = performance.now();
        requestFrame();
      };
      const onLeave = (e: PointerEvent): void => {
        if (e.relatedTarget === null && onFloor) {
          onFloor = false;
          requestFrame();
        }
      };
      const onVisibility = (): void => {
        if (!document.hidden) requestFrame();
      };
      const onMotionChange = (): void => {
        if (mq?.matches) {
          if (rafId) cancelAnimationFrame(rafId);
          rafId = 0;
          waveRef.current = null;
          setGlReady(false);
        } else if (glRef.current) {
          setGlReady(true);
          requestFrame();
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
        syncCanvasRect();
        requestFrameRef.current = requestFrame;
        requestFrame();
        setGlReady(true);
        window.addEventListener("pointermove", onMove, { passive: true });
        window.addEventListener("pointerout", onLeave, { passive: true });
        window.addEventListener("resize", syncCanvasRect);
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
        requestFrameRef.current = () => undefined;
        if (rafId) cancelAnimationFrame(rafId);
        if (typeof ric === "function" && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(idleId);
        } else {
          clearTimeout(idleId);
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerout", onLeave);
        window.removeEventListener("resize", syncCanvasRect);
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
          data-bayer-floor=""
          style={{ width: viewport.w, height: viewport.h }}
        />
      </>
    );
  }),
);
