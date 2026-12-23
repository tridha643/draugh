import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import type { AgentCardState } from "../engine/agentWorking";
import type { Card } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { isSafari, prefersReducedMotion } from "../engine/device";

const BAYER8: readonly number[] = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

const DITHER_RGB: Record<Palette, readonly [number, number, number]> = {
  night: [152, 160, 255],
  black: [152, 160, 255],
  light: [47, 60, 255],
  peach: [47, 60, 255],
  claude: [121, 169, 235],
};

const FRAME_MS = 42;

const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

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
  float t = u_time * 1.25;
  float w1 = 0.5 + 0.5 * sin(dot(pos, dir1) * 0.016 - t);
  float w2 = 0.5 + 0.5 * sin(dot(pos, dir2) * 0.010 + t * 0.35);
  float density = (w1 * 0.8 + w2 * 0.2) * 0.28;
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

interface DitherCanvasProps {
  readonly w: number;
  readonly h: number;
  readonly palette: Palette;
  readonly running: boolean;
}

function DitherCanvas({ w, h, palette, running }: DitherCanvasProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<DitherRuntime | null>(null);
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || prefersReducedMotion()) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    const rt = initDither(canvas, dpr);
    if (!rt) {
      setFallback(true);
      return;
    }
    setFallback(false);
    runtimeRef.current = rt;
    return () => {
      runtimeRef.current = null;
      rt.dispose();
    };
  }, [w, h]);

  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt || !running) return;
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
    return () => cancelAnimationFrame(raf);
  }, [w, h, running]);

  return fallback ? (
    <div className="agent-working__sweep" aria-hidden="true" />
  ) : (
    <canvas ref={canvasRef} className="agent-working__dither" aria-hidden="true" />
  );
}

interface AgentWorkingCardProps {
  readonly card: Card;
  readonly mode: AgentCardState;
  readonly rank: number;
  readonly palette: Palette;
}

function AgentWorkingCard({ card, mode, rank, palette }: AgentWorkingCardProps): ReactElement {
  const { x, y, w, h } = card.frame;
  const cardRef = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);

  // why: browsers keep running animation frames for a visible page, even when the Card is outside the view.
  useEffect(() => {
    const element = cardRef.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)?.isIntersecting ?? true));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={cardRef}
      className="agent-working"
      data-agent-working={card.id}
      data-agent-state={mode}
      data-offscreen={!onScreen || undefined}
      style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h, zIndex: rank }}
    >
      {mode !== "working" && <div className="agent-working__arrival" aria-hidden="true" />}
      {mode === "working" && !isSafari() && <DitherCanvas w={w} h={h} palette={palette} running={onScreen} />}
      <span className="agent-working__pill">
        <span className="agent-working__dot" aria-hidden="true" />
        {mode === "working" ? "Working" : "Updated"}
      </span>
    </div>
  );
}

interface AgentWorkingLayerProps {
  readonly cards: readonly Card[];
  readonly states: ReadonlyMap<string, AgentCardState>;
  readonly ranks: ReadonlyMap<string, number>;
  readonly palette: Palette;
}

export const AgentWorkingLayer = memo(function AgentWorkingLayer({ cards, states, ranks, palette }: AgentWorkingLayerProps): ReactElement {
  return (
    <>
      {cards
        .filter((card) => states.has(card.id))
        .map((card) => (
          <AgentWorkingCard key={card.id} card={card} mode={states.get(card.id) ?? "working"} rank={ranks.get(card.id) ?? 0} palette={palette} />
        ))}
    </>
  );
});
