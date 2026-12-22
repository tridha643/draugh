import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { renderShaderCard } from "./shader-card.ts";

const SHADERTOY =
  "void mainImage(out vec4 c, in vec2 p) { c = vec4(p / iResolution.xy, 0.5 + 0.5 * sin(iTime), 1.0); }";
const PLAIN =
  "precision mediump float;\nuniform vec2 u_resolution;\nvoid main() { gl_FragColor = vec4(gl_FragCoord.xy / u_resolution, 0.0, 1.0); }";
const ES3 = "#version 300 es\nprecision highp float;\nout vec4 o;\nvoid main() { o = vec4(1.0); }";

interface GlOptions {
  readonly compileError?: string;
  readonly linkError?: string;
}

/** Records shader sources and uniform writes; compiles everything unless told otherwise. */
const fakeGl = (opts: GlOptions) => {
  const sources: string[] = [];
  const uniforms = new Map<string, number[]>();
  let draws = 0;
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    FLOAT: 7,
    TRIANGLES: 8,
    createShader: (type: number) => ({ type }),
    shaderSource: (_shader: unknown, text: string) => sources.push(text),
    compileShader: () => undefined,
    getShaderParameter: (shader: { type: number }) => opts.compileError === undefined || shader.type === 1,
    getShaderInfoLog: () => opts.compileError,
    createProgram: () => ({}),
    attachShader: () => undefined,
    bindAttribLocation: () => undefined,
    linkProgram: () => undefined,
    getProgramParameter: () => opts.linkError === undefined,
    getProgramInfoLog: () => opts.linkError,
    useProgram: () => undefined,
    bindBuffer: () => undefined,
    createBuffer: () => ({}),
    bufferData: () => undefined,
    enableVertexAttribArray: () => undefined,
    vertexAttribPointer: () => undefined,
    viewport: () => undefined,
    getUniformLocation: (_program: unknown, name: string) => name,
    uniform1f: (name: string, ...v: number[]) => uniforms.set(name, v),
    uniform2f: (name: string, ...v: number[]) => uniforms.set(name, v),
    uniform3f: (name: string, ...v: number[]) => uniforms.set(name, v),
    uniform4f: (name: string, ...v: number[]) => uniforms.set(name, v),
    drawArrays: () => (draws += 1),
  };
  return { gl, sources, uniforms, draws: () => draws };
};

interface RunOptions extends GlOptions {
  readonly webgl?: "webgl2" | "webgl" | "none";
  readonly reducedMotion?: boolean;
  readonly hidden?: boolean;
}

/** Runs the card's inline script against a tiny DOM: one canvas, toggle, status, and the JSON source. */
const runShader = (source: string, opts: RunOptions = {}) => {
  const html = renderShaderCard(source);
  const json = /<script type="application\/json" id="desk-shader-source">(.*?)<\/script>/s.exec(html)?.[1] ?? "";
  const script = /<script>(.*)<\/script>$/s.exec(html)?.[1] ?? "";
  const fake = fakeGl(opts);
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const on = (type: string, fn: (event: Record<string, unknown>) => void) =>
    listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  const contexts: Array<readonly [string, unknown]> = [];
  let inInit = true;
  let rafLayoutReads = 0;
  let cssWidth = 400;
  let cssHeight = 200;
  const canvas = {
    width: 0,
    height: 0,
    get clientWidth() {
      if (!inInit) rafLayoutReads += 1;
      return cssWidth;
    },
    get clientHeight() {
      if (!inInit) rafLayoutReads += 1;
      return cssHeight;
    },
    getContext: (kind: string, options?: unknown) => {
      contexts.push([kind, options]);
      return (opts.webgl ?? "webgl2") === kind ? fake.gl : null;
    },
    getBoundingClientRect: () => ({ left: 10, bottom: 210, width: cssWidth }),
    addEventListener: on,
  };
  const attrs = new Map<string, string>();
  const toggle = {
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    addEventListener: on,
  };
  const status = { strong: { textContent: "" }, pre: { textContent: "" } };
  const root = {
    dataset: {} as Record<string, string>,
    querySelector: (sel: string) =>
      ({
        canvas,
        ".desk-shader__toggle": toggle,
        ".desk-shader__status strong": status.strong,
        ".desk-shader__status pre": status.pre,
      })[sel],
  };
  const doc = {
    hidden: opts.hidden === true,
    getElementById: (id: string) => (id === "desk-shader" ? root : { textContent: json }),
    addEventListener: on,
  };
  const frames = new Map<number, (now: number) => void>();
  let nextFrameId = 1;
  let resizeCb:
    | ((entries: ReadonlyArray<{ readonly contentRect?: { readonly width: number; readonly height: number } }>) => void)
    | null = null;
  let intersectCb: ((entries: ReadonlyArray<{ readonly isIntersecting: boolean }>) => void) | null = null;
  const observed = { resize: false, intersect: false };
  runInNewContext(script, {
    document: doc,
    matchMedia: () => ({ matches: opts.reducedMotion === true }),
    performance: { now: () => 1000 },
    requestAnimationFrame: (fn: (now: number) => void) => {
      const id = nextFrameId++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      frames.delete(id);
    },
    ResizeObserver: class {
      constructor(
        cb: (
          entries: ReadonlyArray<{ readonly contentRect?: { readonly width: number; readonly height: number } }>,
        ) => void,
      ) {
        resizeCb = cb;
      }
      observe(target: unknown) {
        if (target === canvas) observed.resize = true;
      }
    },
    IntersectionObserver: class {
      constructor(cb: (entries: ReadonlyArray<{ readonly isIntersecting: boolean }>) => void) {
        intersectCb = cb;
      }
      observe(target: unknown) {
        if (target === canvas) observed.intersect = true;
      }
    },
    addEventListener: on,
    devicePixelRatio: 2,
    Float32Array,
    JSON,
    Math,
    String,
    Error,
  });
  inInit = false;
  const fire = (type: string, event: Record<string, unknown> = {}) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  };
  const tick = (now: number) => {
    const first = frames.entries().next().value as [number, (now: number) => void] | undefined;
    if (first === undefined) return;
    frames.delete(first[0]);
    first[1](now);
  };
  const setHidden = (hidden: boolean) => {
    doc.hidden = hidden;
    fire("visibilitychange");
  };
  const setIntersecting = (isIntersecting: boolean) => intersectCb?.([{ isIntersecting }]);
  const triggerResize = (width: number, height: number) => {
    cssWidth = width;
    cssHeight = height;
    resizeCb?.([{ contentRect: { width, height } }]);
  };
  return {
    ...fake,
    root,
    attrs,
    status,
    canvas,
    contexts,
    frames,
    observed,
    rafLayoutReads: () => rafLayoutReads,
    fire,
    tick,
    setHidden,
    setIntersecting,
    triggerResize,
  };
};

describe("adapters/card-render/shader-card renderShaderCard", () => {
  it("lays out the canvas, toggle, status, escaped source, and script-safe JSON", () => {
    const html = renderShaderCard('// </script><b>"x"</b>\nvoid main() {}');
    expect(html.startsWith('<style id="desk-shader-css">\nhtml,body{height:100%;')).toBe(true);
    expect(html).toContain(
      '<main id="desk-shader" class="desk-shader" data-state="running"><canvas aria-label="Live GLSL shader"></canvas><button type="button" class="desk-shader__toggle" aria-pressed="false">Source</button><div class="desk-shader__status" role="alert"><strong></strong><pre></pre></div>',
    );
    expect(html).toContain(
      '<pre class="desk-shader__code"><code>// &lt;/script&gt;&lt;b&gt;&quot;x&quot;&lt;/b&gt;\nvoid main() {}</code></pre></main>',
    );
    expect(html).toContain(
      '<script type="application/json" id="desk-shader-source">"// \\u003c/script>\\u003cb>\\"x\\"\\u003c/b>\\nvoid main() {}"</script>',
    );
    expect(html).toContain(".desk-shader[data-state=error] .desk-shader__status{display:block}");
    expect(html).toContain(".desk-shader[data-source=on] .desk-shader__code{display:block}");
    expect(html).not.toContain("preserveDrawingBuffer");
    expect(html.endsWith("})();</script>")).toBe(true);
  });

  it("wraps a Shadertoy mainImage with uniforms and a main(), then animates without per-frame layout reads", () => {
    const run = runShader(SHADERTOY);
    expect(run.contexts).toEqual([["webgl2", undefined]]);
    expect(run.observed).toEqual({ resize: true, intersect: true });
    expect(run.sources[0]).toBe("attribute vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }");
    expect(run.sources[1]).toBe(
      "precision highp float;\nuniform vec2 u_resolution;\nuniform float u_time;\nuniform vec2 u_mouse;\nuniform vec3 iResolution;\nuniform float iTime;\nuniform vec4 iMouse;\n" +
        SHADERTOY +
        "\nvoid main() {\n  vec4 color = vec4(0.0, 0.0, 0.0, 1.0);\n  mainImage(color, gl_FragCoord.xy);\n  gl_FragColor = color;\n}\n",
    );
    run.tick(3000);
    expect([run.canvas.width, run.canvas.height]).toEqual([800, 400]);
    expect(run.uniforms.get("u_resolution")).toEqual([800, 400]);
    expect(run.uniforms.get("iResolution")).toEqual([800, 400, 1]);
    expect(run.uniforms.get("u_time")).toEqual([2]);
    expect(run.uniforms.get("iTime")).toEqual([2]);
    expect(run.draws()).toBe(1);
    expect(run.frames.size).toBe(1);
    run.fire("pointerdown", { clientX: 60, clientY: 110 });
    run.tick(4000);
    expect(run.uniforms.get("u_mouse")).toEqual([100, 200]);
    expect(run.uniforms.get("iMouse")).toEqual([100, 200, 100, -200]);
    run.fire("pointerup");
    run.fire("pointermove", { clientX: 110, clientY: 160 });
    run.tick(5000);
    expect(run.uniforms.get("iMouse")).toEqual([200, 100, -100, -200]);
    expect(run.rafLayoutReads()).toBe(0);
    run.triggerResize(500, 300);
    expect([run.canvas.width, run.canvas.height]).toEqual([1000, 600]);
    expect(run.rafLayoutReads()).toBe(0);
    expect(run.root.dataset).toEqual({});
  });

  it("pauses rAF while document.hidden or offscreen and resumes cleanly when visible", () => {
    const run = runShader(SHADERTOY);
    run.tick(2000);
    expect(run.draws()).toBe(1);
    expect(run.frames.size).toBe(1);
    run.setHidden(true);
    expect(run.frames.size).toBe(0);
    run.tick(3000);
    expect(run.draws()).toBe(1);
    run.setHidden(false);
    expect(run.frames.size).toBe(1);
    run.tick(4000);
    expect(run.draws()).toBe(2);
    run.setIntersecting(false);
    expect(run.frames.size).toBe(0);
    run.setHidden(true);
    run.setHidden(false);
    // Still offscreen, so visibilitychange must not resume rAF yet.
    expect(run.frames.size).toBe(0);
    run.setIntersecting(true);
    expect(run.frames.size).toBe(1);
    run.tick(5000);
    expect(run.draws()).toBe(3);
  });

  it("keeps a plain main() as written and adds precision only when missing", () => {
    expect(runShader(PLAIN).sources[1]).toBe(PLAIN);
    expect(runShader("void main() { gl_FragColor = vec4(1.0); }").sources[1]).toBe(
      "precision highp float;\nvoid main() { gl_FragColor = vec4(1.0); }",
    );
  });

  it("compiles #version 300 es sources unchanged with a matching vertex shader, on WebGL1 when WebGL2 is missing", () => {
    const run = runShader(ES3, { webgl: "webgl" });
    expect(run.contexts).toEqual([
      ["webgl2", undefined],
      ["webgl", undefined],
    ]);
    expect(run.sources).toEqual(["#version 300 es\nin vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }", ES3]);
  });

  it("draws one still frame under reduced motion, redrawn on resize and pointer moves", () => {
    const run = runShader(SHADERTOY, { reducedMotion: true });
    run.tick(9000);
    expect(run.uniforms.get("iTime")).toEqual([0]);
    expect(run.frames.size).toBe(0);
    run.triggerResize(300, 150);
    expect(run.frames.size).toBe(1);
    run.tick(9100);
    expect([run.canvas.width, run.canvas.height]).toEqual([600, 300]);
    run.fire("pointermove", { clientX: 10, clientY: 210 });
    expect(run.frames.size).toBe(1);
    run.tick(9200);
    expect(run.draws()).toBe(3);
    // A reduced-motion shader loaded in a background tab draws its single frame once visible.
    const hiddenStill = runShader(SHADERTOY, { reducedMotion: true, hidden: true });
    expect(hiddenStill.frames.size).toBe(0);
    hiddenStill.setHidden(false);
    expect(hiddenStill.frames.size).toBe(1);
    hiddenStill.tick(9300);
    expect(hiddenStill.draws()).toBe(1);
    expect(hiddenStill.frames.size).toBe(0);
  });

  it("shows the source with a clear error when WebGL is missing or the shader fails", () => {
    const none = runShader(PLAIN, { webgl: "none" });
    expect(none.root.dataset).toEqual({ state: "error", source: "on" });
    expect(none.attrs.get("aria-pressed")).toBe("true");
    expect(none.status.strong.textContent).toBe("WebGL is unavailable");
    expect(none.status.pre.textContent).toBe(
      "This browser could not create a WebGL context, so the shader source is shown instead.",
    );
    const broken = runShader(PLAIN, { compileError: "ERROR: 0:3: 'foo' : undeclared identifier" });
    expect(broken.status.strong.textContent).toBe("Shader did not compile");
    expect(broken.status.pre.textContent).toBe("ERROR: 0:3: 'foo' : undeclared identifier");
    expect(broken.frames.size).toBe(0);
    expect(runShader(PLAIN, { compileError: "" }).status.pre.textContent).toBe("compile failed");
    expect(runShader(PLAIN, { linkError: "varying mismatch" }).status.pre.textContent).toBe("varying mismatch");
    expect(runShader(PLAIN, { linkError: "" }).status.pre.textContent).toBe("link failed");
  });

  it("toggles the source panel", () => {
    const run = runShader(PLAIN);
    run.fire("click");
    expect(run.root.dataset["source"]).toBe("on");
    expect(run.attrs.get("aria-pressed")).toBe("true");
    run.fire("click");
    expect(run.root.dataset["source"]).toBe("");
    expect(run.attrs.get("aria-pressed")).toBe("false");
  });
});
