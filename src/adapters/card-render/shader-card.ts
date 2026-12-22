import { escapeHtml } from "../../domain/views.ts";

/** Full-bleed canvas, a compile-error overlay, and a source panel the toggle (or a failure) reveals. */
const SHADER_CSS = `
html,body{height:100%;margin:0;overflow:hidden;background:var(--desk-ground)}
.desk-shader{position:relative;height:100%;font:400 13px/1.5 system-ui,sans-serif;color:var(--desk-ink)}
.desk-shader canvas{display:block;width:100%;height:100%;touch-action:none}
.desk-shader__toggle{position:absolute;top:8px;right:8px;z-index:2;min-height:28px;padding:0 10px;font:500 12px/1 system-ui,sans-serif;color:var(--desk-ink);background:var(--desk-surface);border:1px solid var(--desk-rule);border-radius:6px;cursor:pointer}
.desk-shader__toggle[aria-pressed=true]{color:var(--desk-accent);border-color:var(--desk-accent)}
.desk-shader__status{display:none;position:absolute;inset:auto 8px 8px;z-index:2;max-height:45%;overflow:auto;padding:10px 12px;background:var(--desk-surface);border:1px solid var(--desk-rule);border-left:2px solid var(--desk-mark);border-radius:6px}
.desk-shader[data-state=error] .desk-shader__status{display:block}
.desk-shader__status pre{margin:6px 0 0;white-space:pre-wrap;font:400 12px/1.5 ui-monospace,Menlo,monospace;color:var(--desk-soft)}
.desk-shader__code{display:none;position:absolute;inset:0;z-index:1;margin:0;padding:44px 16px 16px;overflow:auto;font:400 12px/1.6 ui-monospace,Menlo,monospace;white-space:pre;tab-size:2;background:var(--desk-surface)}
.desk-shader[data-source=on] .desk-shader__code{display:block}
`;

/**
 * WebGL2 (else WebGL1) fragment shader runner. Sources with `#version 300 es` compile as written; a
 * Shadertoy `mainImage(out vec4, in vec2)` gets `iResolution` / `iTime` / `iMouse` and `u_resolution` /
 * `u_time` / `u_mouse` declared plus a `main()` that calls it; any other source is a plain GLSL ES 1.00
 * `main()` that declares its own uniforms. A missing context or a compile or link failure shows the error
 * over the source. Reduced motion draws one still frame (redrawn on resize and pointer moves).
 */
const SHADER_JS = `(() => {
  const root = document.getElementById("desk-shader");
  const source = JSON.parse(document.getElementById("desk-shader-source").textContent || "\\"\\"");
  const canvas = root.querySelector("canvas");
  const toggle = root.querySelector(".desk-shader__toggle");
  const showSource = (on) => { root.dataset.source = on ? "on" : ""; toggle.setAttribute("aria-pressed", String(on)); };
  toggle.addEventListener("click", () => showSource(root.dataset.source !== "on"));
  const fail = (title, detail) => {
    root.dataset.state = "error";
    root.querySelector(".desk-shader__status strong").textContent = title;
    root.querySelector(".desk-shader__status pre").textContent = detail;
    showSource(true);
  };
  const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
  if (!gl) return fail("WebGL is unavailable", "This browser could not create a WebGL context, so the shader source is shown instead.");
  const es3 = /^\\s*#version\\s+300\\s+es/.test(source);
  const shadertoy = /\\bmainImage\\s*\\(/.test(source);
  const precision = /precision\\s+(lowp|mediump|highp)\\s+float/.test(source) ? "" : "precision highp float;\\n";
  const uniforms = "uniform vec2 u_resolution;\\nuniform float u_time;\\nuniform vec2 u_mouse;\\nuniform vec3 iResolution;\\nuniform float iTime;\\nuniform vec4 iMouse;\\n";
  const entry = "\\nvoid main() {\\n  vec4 color = vec4(0.0, 0.0, 0.0, 1.0);\\n  mainImage(color, gl_FragCoord.xy);\\n  gl_FragColor = color;\\n}\\n";
  const fragment = es3 ? source : shadertoy ? precision + uniforms + source + entry : precision + source;
  const vertex = es3
    ? "#version 300 es\\nin vec2 p;\\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }"
    : "attribute vec2 p;\\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }";
  const compile = (type, text) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || "compile failed");
    return shader;
  };
  const program = gl.createProgram();
  try {
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(program, 0, "p");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "link failed");
  } catch (error) {
    return fail("Shader did not compile", String(error && error.message || error));
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const at = (name) => gl.getUniformLocation(program, name);
  const u = { res: at("u_resolution"), time: at("u_time"), mouse: at("u_mouse"), iRes: at("iResolution"), iTime: at("iTime"), iMouse: at("iMouse") };
  const mouse = { x: 0, y: 0, down: false, cx: 0, cy: 0 };
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const started = performance.now();
  const resize = (cssW, cssH) => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.max(1, Math.round((cssW ?? canvas.clientWidth) * dpr));
    const h = Math.max(1, Math.round((cssH ?? canvas.clientHeight) * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
  };
  resize();
  let inView = true;
  let drawn = false;
  let rafId = 0;
  const active = () => !document.hidden && inView;
  const schedule = () => {
    if (rafId === 0 && active()) rafId = requestAnimationFrame(draw);
  };
  const stop = () => {
    if (rafId !== 0) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };
  const draw = (now) => {
    rafId = 0;
    if (!active() && !still) return;
    drawn = true;
    const t = still ? 0 : (now - started) / 1000;
    gl.uniform2f(u.res, canvas.width, canvas.height);
    gl.uniform1f(u.time, t);
    gl.uniform2f(u.mouse, mouse.x, mouse.y);
    gl.uniform3f(u.iRes, canvas.width, canvas.height, 1);
    gl.uniform1f(u.iTime, t);
    gl.uniform4f(u.iMouse, mouse.x, mouse.y, mouse.down ? mouse.cx : -mouse.cx, -mouse.cy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!still) schedule();
  };
  const redraw = () => { if (still) schedule(); };
  const syncVisibility = () => {
    if (!active()) stop();
    else if (!still || !drawn) schedule();
  };
  const track = (event) => {
    const r = canvas.getBoundingClientRect();
    const scale = canvas.width / Math.max(1, r.width);
    mouse.x = (event.clientX - r.left) * scale;
    mouse.y = (r.bottom - event.clientY) * scale;
    redraw();
  };
  canvas.addEventListener("pointermove", track);
  canvas.addEventListener("pointerdown", (event) => { track(event); mouse.down = true; mouse.cx = mouse.x; mouse.cy = mouse.y; });
  addEventListener("pointerup", () => { mouse.down = false; });
  if (typeof ResizeObserver === "function") {
    new ResizeObserver((entries) => {
      const box = entries && entries[0] && entries[0].contentRect;
      resize(box ? box.width : undefined, box ? box.height : undefined);
      redraw();
    }).observe(canvas);
  }
  addEventListener("resize", () => { resize(); redraw(); });
  if (typeof document.addEventListener === "function") document.addEventListener("visibilitychange", syncVisibility);
  if (typeof IntersectionObserver === "function") {
    new IntersectionObserver((entries) => {
      inView = entries.some((entry) => entry.isIntersecting);
      syncVisibility();
    }).observe(canvas);
  }
  schedule();
})();`;

/** JSON safe inside a `<script>` element: `<` never appears raw, so the source cannot close the tag. */
const scriptJson = (value: string): string => JSON.stringify(value).replaceAll("<", "\\u003c");

/**
 * `shader` card body: a live WebGL `<canvas>` running the card's GLSL fragment shader, with a Source toggle,
 * and a compile-error overlay plus the source when WebGL is missing or the shader fails to build.
 */
export const renderShaderCard = (source: string): string =>
  [
    `<style id="desk-shader-css">${SHADER_CSS}</style>`,
    '<main id="desk-shader" class="desk-shader" data-state="running">',
    '<canvas aria-label="Live GLSL shader"></canvas>',
    '<button type="button" class="desk-shader__toggle" aria-pressed="false">Source</button>',
    '<div class="desk-shader__status" role="alert"><strong></strong><pre></pre></div>',
    `<pre class="desk-shader__code"><code>${escapeHtml(source)}</code></pre>`,
    "</main>",
    `<script type="application/json" id="desk-shader-source">${scriptJson(source)}</script>`,
    `<script>${SHADER_JS}</script>`,
  ].join("");
