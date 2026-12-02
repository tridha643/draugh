import { memo, useEffect, useRef, type ReactElement } from "react";
import type { Card, Palette } from "../types";

/** Classic 8×8 ordered-dither threshold matrix (values 0–63). */
const BAYER8: readonly number[] = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

/** The palette's `--dither` tone, so the shader needs no `getComputedStyle` on palette switches. */
const DITHER_RGB: Record<Palette, readonly [number, number, number]> = {
  night: [152, 160, 255],
  black: [161, 161, 170],
  light: [82, 82, 91],
  peach: [199, 153, 115],
};

/** The wave drifts at ~24fps: calm enough to read as "busy", cheap enough for a few cards at once. */
const FRAME_MS = 42;

const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * The Bayer-8 sine wave: a 162° crest drifting across the card with a slow cross-swell, dithered in 2px blocks.
 * Fill peaks at 34%, so the crest stays a stipple and never reaches the checkerboard that shimmers over card text.
 */
const FRAG_SRC = `
precision mediump float;
uniform float u_dpr;
uniform vec3 u_color;
uniform sampler2D u_bayer;
uniform float u_time;

void main() {
  vec2 blockIdx = floor(gl_FragCoord.xy / (2.0 * u_dpr));
  vec2 pos = blockIdx * 2.0;
  const vec2 dir1 = vec2(-0.9510565, 0.3090170);
  const vec2 dir2 = vec2(0.3090170, 0.9510565);
  float t = u_time * 1.6;
  float w1 = 0.5 + 0.5 * sin(dot(pos, dir1) * 0.0172 - t);
  float w2 = 0.5 + 0.5 * sin(dot(pos, dir2) * 0.0108 + t * 0.37);
  float density = (w1 * 0.8 + w2 * 0.2) * 0.34;
  float threshold = texture2D(u_bayer, (mod(blockIdx, 8.0) + 0.5) / 8.0).r;
  gl_FragColor = vec4(u_color, step(threshold, density));
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

interface DitherRuntime {
  readonly draw: (seconds: number, rgb: readonly [number, number, number]) => void;
  readonly dispose: () => void;
}

function initDither(canvas: HTMLCanvasElement, dpr: number): DitherRuntime | null {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false });
  if (!gl) return null;
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  const bytes = Uint8Array.from(BAYER8, (v) => Math.round(((v + 0.5) / 64) * 255));
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 8, 8, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, bytes);
  gl.uniform1i(gl.getUniformLocation(prog, "u_bayer"), 0);
  gl.uniform1f(gl.getUniformLocation(prog, "u_dpr"), dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);
  const uTime = gl.getUniformLocation(prog, "u_time");
  const uColor = gl.getUniformLocation(prog, "u_color");

  return {
    draw: (seconds, [r, g, b]) => {
      gl.uniform1f(uTime, seconds);
      gl.uniform3f(uColor, r / 255, g / 255, b / 255);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose: () => {
      gl.deleteTexture(tex);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The dither wave over one card; reduced motion (or no WebGL) leaves the static CSS tint underneath. */
function DitherCanvas({ w, h, palette }: { readonly w: number; readonly h: number; readonly palette: Palette }): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || reducedMotion()) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    const rt = initDither(canvas, dpr);
    if (!rt) return;
    const start = performance.now();
    let last = -Infinity;
    let raf = 0;
    const frame = (now: number): void => {
      raf = requestAnimationFrame(frame);
      if (now - last < FRAME_MS) return;
      last = now;
      rt.draw((now - start) / 1000, DITHER_RGB[paletteRef.current]);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      rt.dispose();
    };
  }, [w, h]);

  return <canvas ref={canvasRef} className="agent-working__dither" aria-hidden="true" />;
}

interface AgentWorkingLayerProps {
  readonly cards: readonly Card[];
  readonly ids: ReadonlySet<string>;
  readonly ranks: ReadonlyMap<string, number>;
  readonly palette: Palette;
}

/** One overlay per card an agent is busy with, stacked just above that card. */
export const AgentWorkingLayer = memo(function AgentWorkingLayer({ cards, ids, ranks, palette }: AgentWorkingLayerProps): ReactElement {
  return (
    <>
      {cards
        .filter((card) => ids.has(card.id))
        .map(({ id, frame: { x, y, w, h } }) => (
          <div
            key={id}
            className="agent-working"
            data-agent-working={id}
            style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: ranks.get(id) ?? 0 }}
          >
            <DitherCanvas w={w} h={h} palette={palette} />
            <span className="agent-working__pill">Agent working</span>
          </div>
        ))}
    </>
  );
});
