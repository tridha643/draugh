import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { duplexPair } from "node:stream";
import { runInNewContext } from "node:vm";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cid } from "../../../test/fakes.ts";
import type { CardId } from "../../domain/board-ids.ts";
import type { BoardId } from "../../domain/workspace.ts";
import type { SandboxCard } from "../card-render/card-html.ts";
import { ARROW_DEFS, HTML_KIT_CSS } from "../card-render/surface-kit.ts";
import { PALETTE_TOKENS, paletteCss } from "../card-render/palette-tokens.ts";
import { kitAssets } from "../card-render/kit-assets.ts";
import { CDN_ALLOWLIST, allowedParentOrigins, sandboxCsp } from "./sandbox-csp.ts";
import {
  MAX_PROMPT_CHARS,
  OSCILLATION_WINDOW_MS,
  TRAILING_MEASURE_MS,
  WHEEL_LOCK_MS,
  bridgeJs,
  paletteSwitchJs,
} from "./sandbox-bridge.ts";
import { createSandboxServer } from "./sandbox.ts";
import { renderSandboxDocument } from "./sandbox-document.ts";
import { requestParentOrigins } from "./sandbox-origins.ts";
import { createRenderTokenCodec } from "./render-token.ts";
import { TRACE_CARD_CSS } from "../card-render/trace-card.ts";
import { WHEEL_LOCK_MS as BOARD_WHEEL_LOCK_MS } from "../../../web/src/engine/wheelTarget.ts";

const MAIN_ORIGIN = "http://desk.tail1234.ts.net:4242";

describe("adapters/http/sandbox sandboxCsp", () => {
  it("allows inline + Sideshow CDN scripts/styles/fonts, no network reads, https + main-origin media, and http(s) embeds", () => {
    const directives = new Map(
      sandboxCsp(MAIN_ORIGIN)
        .split("; ")
        .map((d) => [d.slice(0, d.indexOf(" ")), d.slice(d.indexOf(" ") + 1)]),
    );
    const cdns = CDN_ALLOWLIST.join(" ");
    expect(directives.get("default-src")).toBe("'none'");
    expect(directives.get("script-src")).toBe(`'unsafe-inline' ${cdns}`);
    expect(directives.get("style-src")).toBe(`'unsafe-inline' ${cdns}`);
    expect(directives.get("font-src")).toBe(`${cdns} data:`);
    expect(directives.get("img-src")).toBe(`https: ${MAIN_ORIGIN} data: blob:`);
    expect(directives.get("media-src")).toBe(`https: ${MAIN_ORIGIN} data: blob:`);
    expect(directives.get("connect-src")).toBe("'none'");
    expect(directives.get("frame-src")).toBe("https: http:");
    expect(directives.get("frame-ancestors")).toBe(MAIN_ORIGIN);
    expect(directives.get("base-uri")).toBe("'none'");
    expect(directives.get("form-action")).toBe("'none'");
    expect(directives.get("sandbox")).toBe("allow-scripts");
    expect(sandboxCsp(MAIN_ORIGIN, ["https://embed.example", MAIN_ORIGIN])).toContain(
      `frame-ancestors ${MAIN_ORIGIN} https://embed.example`,
    );
    expect(allowedParentOrigins(MAIN_ORIGIN, ["https://embed.example", MAIN_ORIGIN])).toEqual([
      MAIN_ORIGIN,
      "https://embed.example",
    ]);
    expect(CDN_ALLOWLIST).toEqual([
      "https://cdnjs.cloudflare.com",
      "https://esm.sh",
      "https://cdn.jsdelivr.net",
      "https://unpkg.com",
      "https://fonts.googleapis.com",
      "https://fonts.gstatic.com",
    ]);
  });
});

describe("adapters/http/sandbox palettes", () => {
  it("exposes raw Draugh tokens and maps each palette onto --desk-* and Sideshow --color-* roles", () => {
    expect(PALETTE_TOKENS["--night"]).toBe("#1b1c1d");
    expect(PALETTE_TOKENS["--void"]).toBe("#08090a");
    expect(PALETTE_TOKENS["--ground-light"]).toBe("#ffffff");
    expect(PALETTE_TOKENS["--ground-peach"]).toBe("#faf2e9");

    const night = paletteCss("night");
    expect(night).toContain("--desk-ground:var(--night)");
    expect(night).toContain("--color-background-primary:var(--night)");
    expect(night).toContain("--color-background-secondary:var(--screen)");
    expect(night).toContain("--color-text-primary:var(--ink)");
    expect(night).toContain("--color-border-tertiary:var(--rule)");
    expect(night).toContain("--c-teal-text:#6fd0c2");
    expect(night).toContain("--c-coral-text:#f0a987");
    expect(night).toContain("color-scheme:dark");
    expect(night).toContain(
      "html,body{margin:0;height:auto;background:var(--desk-ground);color:var(--desk-ink);overscroll-behavior:contain}body{display:flow-root}",
    );

    const black = paletteCss("black");
    expect(black).toContain("--desk-ground:var(--void)");
    expect(black).toContain("--desk-rule:var(--void-rule)");
    expect(black).toContain("--color-background-primary:var(--void)");
    expect(black).toContain("--color-background-info:rgba(94, 106, 210, 0.2)");
    expect(black).toContain("--color-border-primary:#383b42");

    const light = paletteCss("light");
    expect(light).toContain("--desk-ground:var(--ground-light)");
    expect(light).toContain("--desk-mark:var(--mark-human-light)");
    expect(light).toContain("--color-background-primary:var(--ground-light)");
    expect(light).toContain("--color-text-secondary:#59636e");
    expect(light).toContain("--c-teal-text:#0c6e62");
    expect(light).toContain("--c-coral-text:#a44f28");
    expect(light).toContain("color-scheme:light");

    const peach = paletteCss("peach");
    expect(peach).toContain("--ground-peach:#faf2e9");
    expect(peach).toContain("--desk-ground:var(--ground-peach)");
    expect(peach).toContain("--desk-surface:var(--surface-peach)");
    expect(peach).toContain("--desk-ink:var(--ink-peach)");
    expect(peach).toContain("--desk-soft:var(--soft-peach)");
    expect(peach).toContain("--desk-rule:var(--rule-peach)");
    expect(peach).toContain("--desk-accent:var(--blue)");
    expect(peach).toContain("--desk-mark:var(--mark-human-light)");
    expect(peach).toContain("--color-background-primary:var(--ground-peach)");
    expect(peach).toContain("--color-background-tertiary:#f2e6d8");
    expect(peach).toContain("--color-text-info:var(--blue)");
    expect(peach).toContain("--color-border-primary:#d6c4b2");
    expect(peach).toContain("color-scheme:light");
  });

  it("emits Sideshow font/radius tokens and no foreign theme aliases on every palette", () => {
    for (const palette of ["light", "peach", "black", "night"] as const) {
      const css = paletteCss(palette);
      expect(css).not.toMatch(/[{;]--(?:background|foreground|card|border|radius|primary|muted|accent):/);
      expect(css).toContain("--border-radius-md:8px");
      expect(css).toContain("--border-radius-lg:12px");
      expect(css).toContain("--border-radius-xl:16px");
      expect(css).toMatch(/--font-serif:[^;]*serif/);
      expect(css).toMatch(/--font-mono:[^;]*monospace/);
    }
  });

  it("resolves opt-in Sideshow kits (issues, slides) and keeps default HTML freeform", () => {
    expect(kitAssets(undefined)).toEqual({ css: "", js: "" });
    expect(kitAssets([])).toEqual({ css: "", js: "" });
    const issues = kitAssets(["issues", "issues"]);
    expect(issues).toEqual(kitAssets(["issues"]));
    expect(issues.css).toContain(".stack{");
    expect(issues.css).toContain(".tree{");
    expect(issues.js).toBe("");
    const slides = kitAssets(["slides"]);
    expect(slides.css).toContain(".deck{");
    expect(slides.js).toContain('className = "deck-ctl"');
    const both = kitAssets(["issues", "slides"]);
    expect(both.css).toContain(".badge{");
    expect(both.css).toContain(".deck{");
    expect(both.js).toContain("Previous slide");
    expect(HTML_KIT_CSS).toContain(".c-blue");
    expect(HTML_KIT_CSS).toContain(".box{");
  });
});

const htmlCard = (content: string, kind: SandboxCard["kind"] = "html", kits?: SandboxCard["kits"]): SandboxCard => ({
  id: cid("hero"),
  kind,
  content,
  ...(kits === undefined ? {} : { kits }),
});

const MAIN = "http://127.0.0.1:4242";

describe("adapters/http/sandbox renderSandboxDocument", () => {
  it("wraps an HTML fragment with palette, Sideshow kit, bridge, and #arrow defs", async () => {
    const doc = await renderSandboxDocument(htmlCard("<main>hi</main>"), "black", MAIN);
    expect(doc).toMatch(/^<!doctype html><html><head><meta charset="utf-8">/);
    expect(doc).toContain("--desk-ground:var(--void)");
    expect(doc).toContain('<style id="desk-kit">');
    expect(doc).not.toContain('id="desk-kits"');
    expect(doc).toContain('const cardId = "hero";');
    expect(doc).toContain(`<body>${ARROW_DEFS}<main>hi</main></body>`);
    expect(doc).not.toContain("desk-rich");
    expect(doc).not.toContain("Instrument+Sans");
    expect(doc).toContain("</style><script>");
  });

  it("injects opt-in kit CSS and JS only when requested on HTML cards", async () => {
    const issuesDoc = await renderSandboxDocument(
      htmlCard('<ul class="tree"></ul>', "html", ["issues"]),
      "light",
      MAIN,
    );
    expect(issuesDoc).toContain('<style id="desk-kits">');
    expect(issuesDoc).toContain(".tree{");
    expect(issuesDoc).not.toContain("<script></script>");
    expect(issuesDoc).not.toContain("Previous slide");

    const slidesDoc = await renderSandboxDocument(
      htmlCard('<div class="deck"><div class="slide">1</div></div>', "html", ["slides"]),
      "night",
      MAIN,
    );
    expect(slidesDoc).toContain('<style id="desk-kits">');
    expect(slidesDoc).toContain(".deck{");
    expect(slidesDoc).toContain("Previous slide");
  });

  it("splices the prelude into a full HTML document", async () => {
    const doc = await renderSandboxDocument(
      htmlCard('<!doctype html><html lang="en"><head><title>t</title></head><body class="x"><p>a</p></body></html>'),
      "night",
      MAIN,
    );
    expect(doc).toMatch(/^<!doctype html><html lang="en"><head><meta charset="utf-8">.*<title>t<\/title>/s);
    expect(doc).toContain(`<body class="x">${ARROW_DEFS}<p>a</p>`);
    const headless = await renderSandboxDocument(htmlCard("<html><p>a</p></html>"), "night", MAIN);
    expect(headless).toMatch(/^<html><head><meta charset="utf-8">.*<\/head><p>a<\/p><\/html><svg/s);
  });

  it("rewrites root-relative /a/:id src and poster attributes in HTML cards onto mainOrigin", async () => {
    const html = [
      "<video src=\"/a/demo-1.mp4\" poster='/a/thumb_1.png' controls></video>",
      '<video controls><source SRC = "/a/clip.webm" type="video/webm"></video>',
      '<img src="/a/shot.avif" alt="shot">',
      '<video src="https://example.com/a/remote.mp4"></video>',
      "<p>path /a/demo-1.mp4 stays literal</p>",
    ].join("");
    const doc = await renderSandboxDocument(htmlCard(html), "night", MAIN);
    expect(doc).toContain(`<video src="${MAIN}/a/demo-1.mp4" poster='${MAIN}/a/thumb_1.png' controls></video>`);
    expect(doc).toContain(`<source SRC="${MAIN}/a/clip.webm" type="video/webm">`);
    expect(doc).toContain(`<img src="${MAIN}/a/shot.avif" alt="shot">`);
    expect(doc).toContain('<video src="https://example.com/a/remote.mp4"></video>');
    expect(doc).toContain("<p>path /a/demo-1.mp4 stays literal</p>");
  });

  it("renders Markdown cards as a styled article with Instrument Sans, never raw script", async () => {
    const doc = await renderSandboxDocument(htmlCard("# Hi\n\n<script>alert('x')</script>", "md"), "peach", MAIN);
    expect(doc).toContain('<article class="desk-md"><h1 data-markdown="h1">Hi</h1>');
    expect(doc).toContain('<style id="desk-rich">');
    expect(doc).toContain("family=Instrument+Sans:wght@400;500;600");
    expect(doc).not.toContain("<script>alert");
    expect(doc).toContain(`<body>${ARROW_DEFS}<article`);
  });

  it("renders diff cards through @pierre/diffs", async () => {
    const patch = "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n";
    const doc = await renderSandboxDocument(htmlCard(patch, "diff"), "night", MAIN);
    expect(doc).toContain('<section class="desk-diff" data-layout="unified"><diffs-container class="desk-diff__file">');
    expect(doc).toContain('<style id="desk-rich">');
    const split = await renderSandboxDocument(
      { ...htmlCard(patch, "diff"), meta: { diffLayout: "split" } },
      "night",
      MAIN,
    );
    expect(split).toContain('<section class="desk-diff" data-layout="split">');
  });

  it("renders code, terminal, and json cards natively with the rich sheet", async () => {
    const code = await renderSandboxDocument(
      { ...htmlCard("const a = 1;", "code"), meta: { filename: "a.ts", lineStart: 3 } },
      "light",
      MAIN,
    );
    expect(code).toContain('<span class="desk-code__file">a.ts<span class="desk-code__range">:3-3</span>');
    expect(code).toContain('<style id="desk-rich">');
    expect(code).not.toContain('<style id="desk-kit">');
    const titled = await renderSandboxDocument({ ...htmlCard("ok", "terminal"), title: "make <all>" }, "black", MAIN);
    expect(titled).toContain('<span class="desk-term__title">make &lt;all&gt;</span>');
    expect(titled).toContain('<style id="desk-rich">');
    const untitled = await renderSandboxDocument({ ...htmlCard("ok", "terminal"), meta: { cols: 40 } }, "black", MAIN);
    expect(untitled).toContain('<span class="desk-term__title">terminal</span>');
    expect(untitled).toContain('style="width:40ch"');
    const json = await renderSandboxDocument(htmlCard('{"a":1}', "json"), "peach", MAIN);
    expect(json).toContain('<span class="desk-json__summary">object · 1 key</span>');
    expect(json).toContain('<style id="desk-rich">');
  });

  it("renders trace cards as step rows with the trace sheet and a main-origin download", async () => {
    const content = JSON.stringify({ steps: [{ kind: "tool", title: "Bash ls" }], assetUrl: "/a/t.jsonl" });
    const doc = await renderSandboxDocument(htmlCard(content, "trace"), "night", MAIN);
    expect(doc).toContain(`<body>${ARROW_DEFS}<section class="desk-trace">`);
    expect(doc).toContain('<span class="desk-trace__label">Bash ls</span>');
    expect(doc).toContain(`href="${MAIN}/a/t.jsonl"`);
    expect(doc).toContain(`Instrument+Sans`);
    expect(doc).toContain(`<style id="desk-trace">${TRACE_CARD_CSS}</style><script>`);
    expect(doc).not.toContain("desk-rich");
    expect(doc).not.toContain("desk-text");
  });

  it("renders shader cards as a live WebGL canvas without the rich sheet", async () => {
    const doc = await renderSandboxDocument(
      htmlCard("void main() { gl_FragColor = vec4(1.0); }", "shader"),
      "light",
      MAIN,
    );
    expect(doc).toContain('<body><svg width="0" height="0"');
    expect(doc).toContain('<main id="desk-shader" class="desk-shader" data-state="running"><canvas');
    expect(doc).not.toContain("desk-rich");
    expect(doc).not.toContain('class="desk-text"');
  });

  it("renders other non-HTML kinds as escaped text", async () => {
    const doc = await renderSandboxDocument(htmlCard("<script>alert('x')</script> & \"q\"", "image"), "light", MAIN);
    expect(doc).toContain(
      '<pre class="desk-text">&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;q&quot;</pre>',
    );
    expect(doc).toContain(`<style id="desk-palette">${paletteCss("light")}</style><script>`);
    expect(doc).not.toContain("desk-rich");
    expect(doc).not.toContain("desk-trace");
  });
});

interface BridgeHarness {
  readonly heights: () => ReadonlyArray<number>;
  readonly messages: Array<Record<string, unknown>>;
  readonly targetOrigins: Array<string>;
  readonly resize: (height: number) => void;
  readonly drift: (height: number) => void;
  readonly window: Record<string, unknown>;
  readonly parent: object;
  readonly fire: (type: string, event: Record<string, unknown>) => void;
  readonly message: (source: unknown, data: unknown, origin?: string) => void;
  readonly root: FakeElement;
}

class FakeElement {
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly attributes = new Set<string>();
  parentElement: FakeElement | null = null;
  textContent = "";
  readonly tagName: string;
  readonly classList: ReadonlyArray<string>;
  readonly id: string;
  constructor(tagName: string, classList: ReadonlyArray<string> = [], id = "") {
    this.tagName = tagName;
    this.classList = classList;
    this.id = id;
  }
  get outerHTML(): string {
    return `<${this.tagName.toLowerCase()}>${this.textContent}</${this.tagName.toLowerCase()}>`;
  }
  append(...els: FakeElement[]): void {
    for (const el of els) {
      el.parentElement = this;
      this.children.push(el);
    }
  }
  setAttribute(name: string): void {
    this.attributes.add(name);
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  top = 30;
  isConnected = true;
  clientWidth = 640;
  getBoundingClientRect() {
    return { left: 4, top: this.top, width: 80, height: 20 };
  }
  closest(): null {
    return null;
  }
}

const NOISY_STYLE: Record<string, string> = {
  display: "inline-block",
  fontFamily: '"Instrument Sans", system-ui',
  fontWeight: "normal",
  padding: "0px",
  margin: "",
  border: "none",
  color: "x".repeat(200),
};
let computedStyle: Record<string, string> = NOISY_STYLE;
const observed: unknown[] = [];
const windowEvents = new Map<string, (event: Record<string, unknown>) => void>();

interface FakeBody {
  scrollHeight: number;
  boxHeight: number;
}

interface FakePage {
  readonly elements: ReadonlyArray<Record<string, unknown>>;
  readonly animations: ReadonlyArray<Record<string, unknown>>;
  readonly bodyStyle?: Record<string, string>;
}

const PLAIN_STYLE = {
  content: "normal",
  position: "static",
  overflowX: "visible",
  overflowY: "visible",
  transform: "none",
  transformStyle: "flat",
  willChange: "auto",
};

const pageElement = (style: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  tagName: "DIV",
  style,
  clientWidth: 10,
  scrollWidth: 10,
  clientHeight: 10,
  scrollHeight: 10,
  getClientRects: () => [{}],
  ...extra,
});

const runBridge = (
  cardId: CardId,
  body: FakeBody | null = null,
  extraParentOrigins: ReadonlyArray<string> = [],
  declaration?: string,
  posterVideos: ReadonlyArray<{ poster: string }> = [],
  page: FakePage = { elements: [], animations: [] },
  location?: { readonly search: string },
): BridgeHarness => {
  const messages: Array<Record<string, unknown>> = [];
  const targetOrigins: Array<string> = [];
  let height = 100;
  let onResize = (): void => undefined;
  const window: Record<string, unknown> = {
    scrollY: 0,
    dispatchEvent: vi.fn(),
    innerHeight: 60,
    scrollBy: ({ top: dy }: { top: number }) => {
      const max = Math.max(0, height - Number(window["innerHeight"]));
      window["scrollY"] = Math.max(0, Math.min(max, Number(window["scrollY"]) + dy));
    },
  };
  const parent = {
    postMessage: (msg: Record<string, unknown>, targetOrigin: string) => {
      messages.push(msg);
      targetOrigins.push(targetOrigin);
    },
  };
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  let onMessage = (_event: Record<string, unknown>): void => undefined;
  const root = new FakeElement("HTML");
  Object.defineProperty(root, "scrollHeight", { get: () => height });
  const bodyEl =
    body === null
      ? null
      : {
          get scrollHeight() {
            return body.scrollHeight;
          },
          getBoundingClientRect: () => ({ height: body.boxHeight }),
          style: page.bodyStyle,
          querySelectorAll: () => page.elements,
        };
  observed.length = 0;
  runInNewContext(bridgeJs(cardId, MAIN_ORIGIN, extraParentOrigins), {
    parent,
    location,
    URLSearchParams,
    CustomEvent,
    document: {
      getElementById: (id: string) =>
        id === "draugh-props" && declaration ? { type: "application/json", textContent: declaration } : null,
      querySelectorAll: () => posterVideos,
      getAnimations: () => page.animations,
      documentElement: root,
      body: bodyEl,
      readyState: "complete",
      addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
        listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      },
      createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    },
    addEventListener: (type: string, fn: typeof onMessage) => {
      if (type === "message") onMessage = fn;
      else windowEvents.set(type, fn);
    },
    CSS: { escape: (value: string) => value.replace(/[^\w-]/g, (ch) => `\\${ch}`) },
    getComputedStyle: (el: { style?: Record<string, string>; pseudo?: Record<string, object> }, pseudo?: string) => {
      if (page.elements.length === 0) return computedStyle;
      return { ...PLAIN_STYLE, ...(pseudo ? { content: "none", ...el.pseudo?.[pseudo] } : el.style) };
    },
    window,
    ResizeObserver: class {
      constructor(callback: () => void) {
        onResize = callback;
      }
      observe(target: unknown): void {
        observed.push(target);
      }
    },
    Element: FakeElement,
    URL: class extends URL {
      static override createObjectURL = (blob: Blob): string => `blob:${blob.type}`;
    },
    Image: class {
      onerror = (): void => undefined;
      set src(_value: string) {
        this.onerror();
      }
    },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Object,
    String,
    Boolean,
  });
  onMessage({ source: parent, data: { type: "desk:board-input", on: true }, origin: MAIN_ORIGIN });
  return {
    messages,
    targetOrigins,
    parent,
    root,
    fire: (type, event) => {
      for (const fn of listeners.get(type) ?? []) {
        fn(event);
        if (event["stopped"] === true) return;
      }
    },
    message: (source, data, origin = MAIN_ORIGIN) => onMessage({ source, data, origin }),
    heights: () => messages.filter((m) => m["type"] === "desk:height").map((m) => Number(m["height"])),
    resize: (next) => {
      height = next;
      onResize();
    },
    drift: (next) => {
      height = next;
    },
    window,
  };
};

describe("adapters/http/sandbox paletteSwitchJs", () => {
  it("swaps the #desk-palette sheet only when both source === parent and origin is allowed", () => {
    const parent = {};
    const sheet = { textContent: paletteCss("night") };
    let onMessage = (_event: { source: unknown; origin: string; data: unknown }): void => undefined;
    runInNewContext(paletteSwitchJs(MAIN_ORIGIN, ["https://embed.example"]), {
      parent,
      Object,
      addEventListener: (_type: string, fn: typeof onMessage) => {
        onMessage = fn;
      },
      document: { getElementById: (id: string) => (id === "desk-palette" ? sheet : null) },
    });
    onMessage({ source: {}, origin: MAIN_ORIGIN, data: { type: "desk:palette", palette: "light" } });
    expect(sheet.textContent).toBe(paletteCss("night"));
    onMessage({ source: parent, origin: "https://evil.example", data: { type: "desk:palette", palette: "light" } });
    expect(sheet.textContent).toBe(paletteCss("night"));
    onMessage({ source: parent, origin: MAIN_ORIGIN, data: { type: "desk:palette", palette: "toString" } });
    expect(sheet.textContent).toBe(paletteCss("night"));
    onMessage({ source: parent, origin: MAIN_ORIGIN, data: { type: "desk:palette", palette: "light" } });
    expect(sheet.textContent).toBe(paletteCss("light"));
    onMessage({ source: parent, origin: "https://embed.example", data: { type: "desk:palette", palette: "peach" } });
    expect(sheet.textContent).toBe(paletteCss("peach"));
  });
});

describe("adapters/http/sandbox bridge", () => {
  it("stops the page from scrolling on request and says whether it needs its own layer", () => {
    vi.useFakeTimers();
    const layered = (elements: FakePage["elements"], animations: FakePage["animations"] = [], bodyStyle = {}) => {
      const bridge = runBridge(cid("hero"), { scrollHeight: 10, boxHeight: 10 }, [], undefined, [], {
        elements,
        animations,
        bodyStyle,
      });
      const overflow: string[] = [];
      Object.assign(bridge.root.style, {
        setProperty: (...args: string[]) => void overflow.push(args.join(" ")),
        removeProperty: (name: string) => void overflow.push(`remove ${name}`),
      });
      const layers = () => bridge.messages.filter((m) => m["type"] === "desk:layers").map((m) => m["needed"]);
      bridge.message(bridge.parent, { type: "desk:still", on: true });
      expect(layers()).toEqual([]);
      vi.advanceTimersByTime(400);
      expect(layers()).toHaveLength(1);
      vi.advanceTimersByTime(2_600);
      expect(layers()).toHaveLength(1);
      vi.advanceTimersByTime(400);
      expect(layers()).toHaveLength(2);
      vi.advanceTimersByTime(3_000);
      expect(layers()).toHaveLength(3);
      bridge.message(bridge.parent, { type: "desk:still", on: true });
      bridge.message(bridge.parent, { type: "desk:still", on: false });
      vi.advanceTimersByTime(5_000);
      expect(layers()).toHaveLength(3);
      expect(overflow).toEqual(["overflow hidden important", "overflow hidden important", "remove overflow"]);
      return layers()[0];
    };
    const plain = pageElement({});
    const hidden = { getClientRects: () => [] };
    const transform = (is2D: boolean) => ({ computedStyleMap: () => ({ get: () => ({ is2D }) }) });
    const moving = (playState: string, frame: object) => ({ playState, effect: { getKeyframes: () => [frame] } });
    expect(layered([plain])).toBe(false);
    expect(layered([pageElement({ overflowY: "auto", overflowX: "scroll" })])).toBe(false);
    expect(layered([pageElement({ transform: "matrix(1, 0, 0, 1, 5, 0)" }, transform(true))])).toBe(false);
    expect(layered([pageElement({ transform: "matrix(1, 0, 0, 1, 5, 0)" })])).toBe(false);
    expect(layered([pageElement({ willChange: "scroll-position, contents" })])).toBe(false);
    expect(layered([pageElement({ position: "fixed" }, hidden)])).toBe(false);
    expect(layered([pageElement({}, { pseudo: { "::before": { willChange: "transform" } } })])).toBe(false);
    expect(layered([plain], [moving("finished", { opacity: "0" }), moving("running", { color: "red" })])).toBe(false);

    for (const tagName of ["VIDEO", "CANVAS", "IFRAME", "EMBED", "OBJECT"])
      expect(layered([plain, pageElement({}, { tagName })])).toBe(true);
    for (const style of [
      { position: "fixed" },
      { backdropFilter: "blur(4px)" },
      { webkitBackdropFilter: "blur(4px)" },
      { transformStyle: "preserve-3d" },
      { transform: "matrix3d(1)" },
      { willChange: "color, transform" },
      { willChange: "-webkit-backdrop-filter" },
    ])
      expect(layered([pageElement(style)])).toBe(true);
    expect(layered([pageElement({ transform: "matrix(1, 0, 0, 1, 0, 0)" }, transform(false))])).toBe(true);
    expect(layered([pageElement({ overflowX: "auto" }, { scrollWidth: 11 })])).toBe(true);
    expect(layered([pageElement({ overflowY: "scroll" }, { scrollHeight: 11 })])).toBe(true);
    expect(layered([pageElement({}, { scrollHeight: 11, scrollWidth: 11 })])).toBe(false);
    expect(layered([plain], [moving("running", { transform: "none" })])).toBe(true);
    for (const pseudo of ["::before", "::after"])
      expect(layered([pageElement({}, { pseudo: { [pseudo]: { content: '""', willChange: "transform" } } })])).toBe(
        true,
      );
    expect(layered([plain], [], { willChange: "transform" })).toBe(true);
    const inShadow = pageElement({ position: "fixed" });
    expect(layered([pageElement({}, { shadowRoot: { querySelectorAll: () => [inShadow] } })])).toBe(true);
    expect(layered(Array.from({ length: 3_000 }, () => plain))).toBe(false);
    expect(layered(Array.from({ length: 3_001 }, () => plain))).toBe(true);
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pickEvent = (target: unknown) => {
    const calls: string[] = [];
    const event: Record<string, unknown> = {
      target,
      preventDefault: () => calls.push("preventDefault"),
      stopImmediatePropagation: () => {
        calls.push("stop");
        event["stopped"] = true;
      },
    };
    return { calls, event };
  };

  it("asks the board for images, videos and posters the card could not load, and shows what it sends", () => {
    const video = Object.assign(new FakeElement("VIDEO"), { src: `${MAIN_ORIGIN}/a/clip.mp4` });
    const twin = Object.assign(new FakeElement("VIDEO"), { src: video.src });
    const wrapper = Object.assign(new FakeElement("VIDEO"), { src: "" });
    const source = Object.assign(new FakeElement("SOURCE"), { src: `${MAIN_ORIGIN}/a/alt.webm` });
    wrapper.append(source);
    const poster = { poster: `${MAIN_ORIGIN}/a/poster.png` };
    const bridge = runBridge(cid("hero"), null, [], undefined, [poster, { poster: "https://cdn.example/a/p.png" }]);
    for (const target of [video, twin, source]) bridge.fire("error", { target });
    const asked = () => bridge.messages.filter((m) => m["type"] === "desk:asset").map((m) => m["path"]);
    expect(asked()).toEqual(["/a/poster.png", "/a/clip.mp4", "/a/alt.webm"]);

    const send = (path: string, type: string, from: unknown = bridge.parent) =>
      bridge.message(from, { type: "desk:asset", path, blob: new Blob([], { type }) });
    send("/a/clip.mp4", "video/mp4", {});
    expect(video.src).toBe(`${MAIN_ORIGIN}/a/clip.mp4`);
    send("/a/clip.mp4", "video/mp4");
    send("/a/alt.webm", "video/webm");
    send("/a/poster.png", "image/png");
    send("/a/unasked.png", "image/png");
    expect([video.src, twin.src, wrapper.src]).toEqual(["blob:video/mp4", "blob:video/mp4", "blob:video/webm"]);
    expect(poster.poster).toBe("blob:image/png");

    bridge.fire("error", { target: source });
    send("/a/alt.webm", "video/ogg");
    expect(wrapper.src).toBe("blob:video/webm");
    expect(asked()).toHaveLength(4);
  });

  it("never asks the board for files that are not Draugh assets", () => {
    const bridge = runBridge(cid("hero"));
    const failed = (tag: string, src: string) => Object.assign(new FakeElement(tag), { src });
    for (const target of [
      failed("IMG", "https://cdn.example/a/shot.png"),
      failed("IMG", `${MAIN_ORIGIN}/v1/board`),
      failed("IMG", ""),
      failed("IMG", "blob:null/1234"),
      failed("SCRIPT", `${MAIN_ORIGIN}/a/x.js`),
      { tagName: "IMG", src: `${MAIN_ORIGIN}/a/shot.png` },
    ])
      bridge.fire("error", { target });
    expect(bridge.messages.filter((m) => m["type"] === "desk:asset")).toEqual([]);
  });

  it("seeds controls on load and accepts preview values from the parent for this declaration only", () => {
    const declaration = JSON.stringify({
      controls: [
        { key: "gap", default: 4 },
        { key: "visible", default: true },
      ],
      values: { visible: false },
    });
    const bridge = runBridge(cid("hero"), null, [], declaration);
    const dispatch = bridge.window["dispatchEvent"];
    expect(bridge.messages).toContainEqual({ type: "desk:props-ready", cardId: "hero", declaration });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "draugh:props", detail: { gap: 4, visible: false } }),
    );
    const update = { type: "desk:props", declaration, values: { gap: 16, visible: true } };
    bridge.message({}, update);
    bridge.message(bridge.parent, update, "https://other.example");
    bridge.message(bridge.parent, { ...update, declaration: "old" });
    expect(dispatch).toHaveBeenCalledTimes(1);
    bridge.message(bridge.parent, update);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: "draugh:props", detail: update.values }));
  });

  it("names the Card revision its page was asked for beside its controls", () => {
    const search = "?palette=night&rev=7";
    const { messages } = runBridge(cid("hero"), null, [], '{"controls":[]}', [], undefined, { search });
    expect(messages).toContainEqual(expect.objectContaining({ type: "desk:props-ready", rev: "7" }));
  });

  it("picks a semantic SVG group from a nested path with a quoted target", () => {
    const bridge = runBridge(cid("hero"));
    const group = new FakeElement("G");
    const child = new FakeElement("path");
    group.setAttribute("data-draugh-target");
    Object.assign(group, { getAttribute: () => 'dep:"pg"' });
    Object.assign(child, { closest: (selector: string) => (selector === "[data-draugh-target]" ? group : null) });
    group.append(child);
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true });
    bridge.fire("click", pickEvent(child).event);
    expect(bridge.messages.at(-1)).toMatchObject({
      tag: "g",
      selector: "[data-draugh-target=" + JSON.stringify('dep:"pg"') + "]",
    });
  });

  it("picks a hovered element only while inspect is on, from the parent only", () => {
    const bridge = runBridge(cid("hero"));
    const main = new FakeElement("MAIN");
    const first = new FakeElement("BUTTON", ["btn", "btn-primary", "wide"]);
    const second = new FakeElement("BUTTON", ["btn"]);
    second.textContent = "  Ship\n it  ";
    bridge.root.append(main);
    main.append(first, second);
    const idle = pickEvent(second);
    bridge.fire("click", idle.event);
    expect(idle.calls).toEqual([]);
    bridge.message({}, { type: "desk:inspect", enabled: true });
    bridge.fire("click", pickEvent(second).event);
    expect(bridge.messages.some((m) => m["type"] === "desk:element-picked")).toBe(false);
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true });
    expect(bridge.root.style["cursor"]).toBe("crosshair");
    bridge.fire("pointermove", { target: first });
    const [box, badge] = bridge.root.children.filter((el) => el.hasAttribute("data-desk-inspect"));
    expect(box?.style["cssText"]).toContain("border:1px solid #2f3cff");
    expect(badge?.style["cssText"]).toContain("background:#2f3cff");
    expect(box?.style).toMatchObject({ display: "block", left: "4px", top: "30px", width: "80px", height: "20px" });
    expect(badge?.textContent).toBe("button.btn.btn-primary");
    bridge.fire("pointermove", { target: badge });
    expect(badge?.textContent).toBe("button.btn.btn-primary");
    const pick = pickEvent(second);
    bridge.fire("click", pick.event);
    expect(pick.calls).toEqual(["preventDefault", "stop"]);
    expect(bridge.messages.at(-1)).toEqual({
      cardId: "hero",
      type: "desk:element-picked",
      selector: "main > button.btn:nth-of-type(2)",
      tag: "button",
      textSnippet: "Ship it",
      outerHtmlSnippet: "<button>  Ship\n it  </button>",
      styles: {
        display: "inline-block",
        fontFamily: '"Instrument Sans", system-ui',
        color: `${"x".repeat(159)}\u2026`,
      },
      rect: { x: 4, y: 30, w: 80, h: 20 },
      page: { x: 0, y: 0, w: 640, h: 100 },
    });
    expect(bridge.root.style["cursor"]).toBe("");
    expect(box?.style["display"]).toBe("none");
  });

  it("measures from the element the board keeps, follows it, and picks afresh once it is gone", () => {
    const bridge = runBridge(cid("hero"));
    const [first, second] = [new FakeElement("H1"), new FakeElement("P")];
    bridge.root.append(first, second);
    const inspect = (enabled: boolean, keep: boolean) =>
      bridge.message(bridge.parent, { type: "desk:inspect", enabled, keep });
    const click = (el: FakeElement) => {
      const before = bridge.messages.length;
      bridge.fire("click", pickEvent(el).event);
      return bridge.messages.slice(before)[0];
    };
    const outline = () => bridge.root.children.find((el) => el.style["cssText"]?.includes("dashed"))?.style;

    inspect(true, false);
    expect(click(first)).not.toHaveProperty("from");
    inspect(false, true);
    expect(outline()).toMatchObject({ display: "block", top: "30px" });
    first.top = 12;
    windowEvents.get("scroll")?.({});
    expect(outline()).toMatchObject({ top: "12px" });

    inspect(true, true);
    expect(click(first)).toBeUndefined();
    expect(click(second)).toMatchObject({
      selector: "p",
      from: { selector: "h1", rect: { x: 4, y: 12, w: 80, h: 20 } },
    });

    inspect(true, true);
    first.isConnected = false;
    expect(click(second)).not.toHaveProperty("from");
    inspect(false, false);
    expect(outline()).toMatchObject({ display: "none" });
    inspect(true, false);
    expect(click(second)).not.toHaveProperty("from");
  });

  it("reports every tracked computed style of a picked element", () => {
    const props = [
      "display",
      "position",
      "width",
      "height",
      "padding",
      "margin",
      "gap",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "letterSpacing",
      "color",
      "backgroundColor",
      "border",
      "borderRadius",
      "opacity",
    ];
    computedStyle = Object.fromEntries(props.map((p, i) => [p, `v${i}`]));
    const bridge = runBridge(cid("hero"));
    const p = new FakeElement("P");
    bridge.root.append(p);
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true });
    bridge.fire("click", pickEvent(p).event);
    computedStyle = NOISY_STYLE;
    expect(bridge.messages.at(-1)?.["styles"]).toEqual(Object.fromEntries(props.map((p, i) => [p, `v${i}`])));
  });

  it("anchors selectors at the nearest id, caps long snippets, and cancels on Escape", () => {
    const bridge = runBridge(cid("hero"));
    const section = new FakeElement("SECTION", [], "hero:top");
    const p = new FakeElement("P");
    p.textContent = "x".repeat(300);
    bridge.root.append(section);
    section.append(p);
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true });
    bridge.fire("click", pickEvent(p).event);
    const picked = bridge.messages.at(-1) ?? {};
    expect(picked["selector"]).toBe("#hero\\:top > p");
    expect(String(picked["textSnippet"])).toHaveLength(240);
    expect(String(picked["outerHtmlSnippet"])).toHaveLength(307);
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true });
    bridge.fire("click", pickEvent({}).event);
    expect(bridge.messages.at(-1)).toBe(picked);
    bridge.fire("keydown", { key: "Enter" });
    bridge.fire("keydown", { key: "Escape" });
    expect(bridge.messages.at(-1)).toEqual({ cardId: "hero", type: "desk:inspect-cancel" });
    expect(bridge.messages.some((m) => m["type"] === "desk:escape")).toBe(false);
    bridge.fire("keydown", { key: "Escape" });
    expect(bridge.messages.filter((m) => m["type"] === "desk:inspect-cancel")).toHaveLength(1);
    expect(bridge.messages.at(-1)).toEqual({ cardId: "hero", type: "desk:escape" });
    bridge.message(bridge.parent, { type: "desk:other" });
    bridge.message(bridge.parent, null);
  });

  it("forwards the board-switch shortcut to the board and swallows it", () => {
    const bridge = runBridge(cid("hero"));
    const before = bridge.messages.length;
    const press = (event: Record<string, unknown>) => {
      let prevented = false;
      bridge.fire("keydown", { key: "", code: "", ...event, preventDefault: () => (prevented = true) });
      return prevented;
    };
    expect(press({ key: "ArrowUp", metaKey: true, altKey: true })).toBe(true);
    expect(press({ key: "ArrowDown", metaKey: true, altKey: true })).toBe(true);
    expect(press({ code: "BracketLeft", altKey: true })).toBe(true);
    expect(press({ code: "BracketRight", altKey: true })).toBe(true);
    expect(bridge.messages.slice(before)).toEqual([
      { cardId: "hero", type: "desk:switch-board", step: -1 },
      { cardId: "hero", type: "desk:switch-board", step: 1 },
      { cardId: "hero", type: "desk:switch-board", step: -1 },
      { cardId: "hero", type: "desk:switch-board", step: 1 },
    ]);
    const ignored = [
      { key: "ArrowUp", metaKey: true },
      { key: "ArrowUp", altKey: true },
      { key: "ArrowLeft", metaKey: true, altKey: true },
      { key: "ArrowUp", metaKey: true, altKey: true, shiftKey: true },
      { key: "ArrowUp", metaKey: true, altKey: true, ctrlKey: true },
      { code: "BracketLeft", altKey: true, metaKey: true },
      { code: "BracketLeft" },
      { code: "KeyA", altKey: true },
    ];
    for (const event of ignored) expect(press(event)).toBe(false);
    expect(bridge.messages).toHaveLength(before + 4);
  });

  it("forwards Escape to the board outside inspect mode, and no other key", () => {
    const bridge = runBridge(cid("hero"));
    const before = bridge.messages.length;
    bridge.fire("keydown", { key: "Enter" });
    expect(bridge.messages).toHaveLength(before);
    bridge.fire("keydown", { key: "Escape" });
    expect(bridge.messages.slice(before)).toEqual([{ cardId: "hero", type: "desk:escape" }]);
  });

  describe("board gestures from an engaged card", () => {
    const windowListener = (type: string): ((event: Record<string, unknown>) => void) => {
      const fn = windowEvents.get(type);
      if (!fn) throw new Error(`no ${type} listener`);
      return fn;
    };
    const wheel = (event: Record<string, unknown>): boolean => {
      let prevented = false;
      windowListener("wheel")({
        deltaX: 0,
        deltaY: 0,
        deltaMode: 0,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        clientX: 12,
        clientY: 34,
        timeStamp: 0,
        cancelable: true,
        ...event,
        preventDefault: () => (prevented = true),
      });
      return prevented;
    };
    const wheelPosts = (bridge: BridgeHarness) => bridge.messages.filter((m) => m["type"] === "desk:wheel");
    afterEach(() => {
      computedStyle = NOISY_STYLE;
    });

    it("forwards pinch-zoom with every field and swallows the browser zoom", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      expect(wheel({ deltaY: -6.5, ctrlKey: true, timeStamp: 10 })).toBe(true);
      expect(wheel({ deltaY: 3, deltaMode: 1, metaKey: true, shiftKey: true, timeStamp: 20 })).toBe(true);
      expect(wheelPosts(bridge)).toEqual([
        {
          cardId: "hero",
          type: "desk:wheel",
          deltaX: 0,
          deltaY: -6.5,
          deltaMode: 0,
          ctrlKey: true,
          metaKey: false,
          shiftKey: false,
          clientX: 12,
          clientY: 34,
        },
        {
          cardId: "hero",
          type: "desk:wheel",
          deltaX: 0,
          deltaY: 3,
          deltaMode: 1,
          ctrlKey: false,
          metaKey: true,
          shiftKey: true,
          clientX: 12,
          clientY: 34,
        },
      ]);
    });

    it("ends a wheel gesture after the same pause as the board", () => {
      expect(WHEEL_LOCK_MS).toBe(BOARD_WHEEL_LOCK_MS);
    });

    it("lets the card scroll while it has room, then hands a fresh gesture past the edge to the board", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      expect(wheel({ deltaY: 30, timeStamp: 1000 })).toBe(false);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 30, timeStamp: 1000 + WHEEL_LOCK_MS })).toBe(false);
      expect(wheelPosts(bridge)).toEqual([]);
      expect(wheel({ deltaY: 30, timeStamp: 1001 + 2 * WHEEL_LOCK_MS })).toBe(true);
      expect(wheel({ deltaY: -30, timeStamp: 1001 + 3 * WHEEL_LOCK_MS })).toBe(true);
      expect(wheelPosts(bridge)).toHaveLength(2);
      expect(wheel({ deltaY: -30, timeStamp: 1002 + 4 * WHEEL_LOCK_MS })).toBe(false);
      bridge.window["scrollY"] = 0;
      expect(wheel({ deltaY: -30, timeStamp: 1003 + 5 * WHEEL_LOCK_MS })).toBe(true);
      expect(wheel({ deltaY: 0, timeStamp: 1004 + 6 * WHEEL_LOCK_MS })).toBe(false);
    });

    it("keeps a card's gesture off the board after a pause, until a new gesture starts", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      expect(wheel({ deltaY: 30, timeStamp: 1000 })).toBe(false);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 30, timeStamp: 2000, cancelable: false })).toBe(false);
      expect(wheel({ deltaY: -30, timeStamp: 2010, cancelable: false })).toBe(false);
      expect(wheelPosts(bridge)).toEqual([]);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 30, timeStamp: 3000 })).toBe(true);
      expect(wheelPosts(bridge)).toHaveLength(1);
    });

    it("never moves the board on a scroll the browser already gave to the card", () => {
      const bridge = runBridge(cid("hero"));
      expect(wheel({ deltaY: 30, timeStamp: 1000, cancelable: false })).toBe(false);
      expect(wheel({ deltaY: 10, timeStamp: 1016, cancelable: false, metaKey: true })).toBe(false);
      expect(wheel({ deltaY: 5, timeStamp: 1032, cancelable: false, ctrlKey: true })).toBe(false);
      expect(wheelPosts(bridge)).toEqual([]);
    });

    it("hands the next swipe to the board as soon as it starts, at the end of a card", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      expect(wheel({ deltaY: 30, timeStamp: 1000 })).toBe(false);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 5, timeStamp: 1016 })).toBe(false);
      expect(wheel({ deltaY: 4, timeStamp: 1032, cancelable: false })).toBe(false);
      expect(wheel({ deltaY: 2, timeStamp: 1132 })).toBe(true);
      expect(wheel({ deltaY: 2, timeStamp: 1148 })).toBe(true);
      expect(wheelPosts(bridge)).toHaveLength(2);
    });

    it("lets the next swipe scroll the card back from its end", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 4, timeStamp: 1000, cancelable: false })).toBe(false);
      expect(wheel({ deltaY: -2, timeStamp: 1056 })).toBe(false);
      expect(wheelPosts(bridge)).toEqual([]);
    });

    it("keeps a new swipe on the card when it reaches the end", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 12, timeStamp: 1000 })).toBe(true);
      expect(wheel({ deltaY: 1, timeStamp: 1016 })).toBe(true);
      expect(wheel({ deltaY: -1, timeStamp: 1100 })).toBe(true);
      expect(wheel({ deltaY: -9, timeStamp: 1116 })).toBe(false);
      bridge.window["scrollY"] = 0;
      expect(wheel({ deltaY: -30, timeStamp: 1132 })).toBe(false);
    });

    it.each([
      ["a swipe that ramps up", "16,1 100,-1 16,-3 16,-4", "board board board card"],
      ["a swipe after the longest gap", `16,3 ${WHEEL_LOCK_MS},-8 16,-16 16,-17`, "board card card card"],
      ["a swipe after the shortest gap", "16,1 80,-1 16,-4,3", "board board card"],
      ["a sideways swipe", "16,1 100,0,1 16,0,9", "board board card"],
      ["a steady new swipe after momentum", "16,1 100,-20 16,-20", "board card card"],
      [
        "a slowing pan and a paused reversal",
        "16,9 16,6 16,3 16,2 200,-1 16,-3 16,-9 16,-14",
        "board board board board board board board board",
      ],
      ["a pause and accelerating reversal", "16,10 200,-1 16,-3 16,-9 16,-14", "board board board board board"],
      ["momentum after a busy page", "112,-70 16,-10 0,-9 33,-18", "board board board board"],
      ["a gesture that speeds up without a gap", "79,-1 16,-30", "board board"],
      ["fingers that rest, then turn back at a steady speed", "228,-6 16,-7 16,-6", "board board board"],
      ["a mouse wheel that spins faster", "120,-40 60,-40 20,-40", "board board board"],
    ])("tells a new swipe from momentum after a board pan: %s", (_name, waitAndDeltas, owners) => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      Object.assign(bridge.window, { scrollY: 240, innerWidth: 300 });
      Object.defineProperty(bridge.root, "scrollWidth", { value: 500 });
      expect(wheel({ deltaY: 12, timeStamp: 1000 })).toBe(true);
      let timeStamp = 1000;
      const seen = waitAndDeltas.split(" ").map((step) => {
        const [wait = 0, deltaY = 0, deltaX = 0] = step.split(",").map(Number);
        return wheel({ deltaY, deltaX, timeStamp: (timeStamp += wait) }) ? "board" : "card";
      });
      expect(seen.join(" ")).toBe(owners);
    });

    it("keeps one owner when a gesture speeds up after a full pause", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      expect(wheel({ deltaY: 1, timeStamp: 1000 })).toBe(false);
      bridge.window["scrollY"] = 240;
      expect(wheel({ deltaY: 30, timeStamp: 1016 })).toBe(false);
    });

    it("hands a horizontal swipe to the board unless the card overflows sideways", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      expect(wheel({ deltaX: 40, deltaY: 2, timeStamp: 1000 })).toBe(true);
      bridge.window["innerWidth"] = 300;
      Object.defineProperty(bridge.root, "scrollWidth", { value: 500 });
      expect(wheel({ deltaX: 40, deltaY: 2, timeStamp: 2000 })).toBe(false);
      expect(wheel({ deltaX: -40, timeStamp: 3000 })).toBe(true);
      bridge.window["scrollX"] = 200;
      expect(wheel({ deltaX: -40, timeStamp: 4000 })).toBe(false);
      expect(wheel({ deltaX: 40, timeStamp: 5000 })).toBe(true);
    });

    it("lets an inner scroll pane with room keep the wheel", () => {
      const bridge = runBridge(cid("hero"));
      bridge.window["innerHeight"] = 100;
      const pane = Object.assign(new FakeElement("DIV"), {
        scrollTop: 0,
        scrollHeight: 400,
        clientHeight: 100,
        scrollLeft: 0,
        scrollWidth: 100,
        clientWidth: 100,
      });
      const leaf = new FakeElement("P");
      bridge.root.append(pane);
      pane.append(leaf);
      computedStyle = { overflowY: "auto", overflowX: "hidden" };
      expect(wheel({ deltaY: 20, target: leaf, timeStamp: 1000 })).toBe(false);
      pane.scrollTop = 300;
      expect(wheel({ deltaY: 20, target: leaf, timeStamp: 2000 })).toBe(true);
      expect(wheel({ deltaY: -20, target: leaf, timeStamp: 3000 })).toBe(false);
      computedStyle = { overflowY: "scroll", overflowX: "scroll" };
      expect(wheel({ deltaY: -20, target: leaf, timeStamp: 4000 })).toBe(false);
      expect(wheel({ deltaX: 20, target: leaf, timeStamp: 5000 })).toBe(true);
      pane.scrollWidth = 300;
      expect(wheel({ deltaX: 20, target: leaf, timeStamp: 6000 })).toBe(false);
      computedStyle = { overflowY: "hidden", overflowX: "visible" };
      expect(wheel({ deltaY: -20, target: leaf, timeStamp: 7000 })).toBe(true);
      expect(wheel({ deltaX: 20, target: leaf, timeStamp: 8000 })).toBe(true);
      expect(wheel({ deltaY: -20, target: { tagName: "P" }, timeStamp: 9000 })).toBe(true);
    });

    it("forwards Safari pinch gestures and blocks page zoom", () => {
      const bridge = runBridge(cid("hero"));
      const calls: string[] = [];
      for (const [phase, scale] of [
        ["start", 1],
        ["change", 1.6],
        ["end", 1.8],
      ] as const) {
        windowListener(`gesture${phase}`)({ scale, clientX: 5, clientY: 6, preventDefault: () => calls.push(phase) });
      }
      expect(calls).toEqual(["start", "change", "end"]);
      expect(bridge.messages.filter((m) => m["type"] === "desk:gesture")).toEqual([
        { cardId: "hero", type: "desk:gesture", phase: "start", scale: 1, clientX: 5, clientY: 6 },
        { cardId: "hero", type: "desk:gesture", phase: "change", scale: 1.6, clientX: 5, clientY: 6 },
        { cardId: "hero", type: "desk:gesture", phase: "end", scale: 1.8, clientX: 5, clientY: 6 },
      ]);
    });

    it("leaves wheel, pinch and keys to the page while no Board takes them, but still scrolls and reports Escape", () => {
      const bridge = runBridge(cid("hero"));
      bridge.resize(300);
      bridge.message(bridge.parent, { type: "desk:board-input", on: false });
      bridge.window["scrollY"] = 240;
      const before = bridge.messages.length;
      const preventDefault = vi.fn();
      expect(wheel({ deltaY: 30, timeStamp: 1000 })).toBe(false);
      expect(wheel({ deltaY: 30, timeStamp: 2000, ctrlKey: true })).toBe(false);
      for (const phase of ["start", "change", "end"]) windowListener(`gesture${phase}`)({ scale: 1, preventDefault });
      bridge.fire("keydown", { key: " ", code: "Space", preventDefault });
      bridge.fire("keyup", { key: " ", code: "Space", preventDefault });
      bridge.fire("keydown", { key: "=", code: "Equal", metaKey: true, preventDefault });
      expect(preventDefault).not.toHaveBeenCalled();
      expect(bridge.messages).toHaveLength(before);
      bridge.message(bridge.parent, { type: "desk:scroll", dy: -40 });
      bridge.fire("keydown", { key: "Escape", code: "Escape", preventDefault });
      expect(bridge.messages.slice(before)).toEqual([
        { cardId: "hero", type: "desk:scroll-state", top: 200, max: 240 },
        { cardId: "hero", type: "desk:escape" },
      ]);
    });

    it("forwards Space and the canvas shortcuts, but never steals a key from a text field", () => {
      const bridge = runBridge(cid("hero"));
      const before = bridge.messages.length;
      const press = (type: string, event: Record<string, unknown>) => {
        let prevented = false;
        bridge.fire(type, { key: "", code: "", ...event, preventDefault: () => (prevented = true) });
        return prevented;
      };
      const input = new FakeElement("INPUT");
      const editable = Object.assign(new FakeElement("DIV"), { isContentEditable: true });
      expect(press("keydown", { key: " ", code: "Space" })).toBe(true);
      expect(press("keyup", { key: " ", code: "Space", target: input })).toBe(false);
      expect(press("keydown", { key: "=", code: "Equal", metaKey: true, target: input })).toBe(true);
      expect(press("keydown", { key: "K", code: "KeyK", ctrlKey: true })).toBe(true);
      expect(press("keydown", { key: "!", code: "Digit1", shiftKey: true })).toBe(true);
      expect(press("keydown", { key: "@", code: "Digit2", shiftKey: true })).toBe(true);
      expect(press("keydown", { key: "?", code: "Slash", shiftKey: true })).toBe(true);
      const ignored = [
        { key: " ", code: "Space", target: input },
        { key: " ", code: "Space", target: editable },
        { key: " ", code: "Space", target: new FakeElement("BUTTON") },
        { key: "?", code: "Slash", target: new FakeElement("TEXTAREA") },
        { key: " ", code: "Space", altKey: true },
        { key: "=", code: "Equal", metaKey: true, altKey: true },
        { key: "a", code: "KeyA", metaKey: true },
        { key: "a", code: "KeyA" },
        { key: "1", code: "Digit1" },
        { key: "2", code: "Digit2" },
        { key: "@", code: "Digit2", shiftKey: true, target: input },
        { key: "@", code: "Digit2", shiftKey: true, target: editable },
        { key: "@", code: "Digit2", shiftKey: true, altKey: true },
      ];
      for (const event of ignored) expect(press("keydown", event)).toBe(false);
      expect(press("keyup", { key: "a", code: "KeyA" })).toBe(false);
      const key = (phase: string, k: string, code: string, mods: Record<string, boolean> = {}) => ({
        cardId: "hero",
        type: "desk:key",
        phase,
        key: k,
        code,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        ...mods,
      });
      expect(bridge.messages.slice(before)).toEqual([
        key("down", " ", "Space"),
        key("up", " ", "Space"),
        key("down", "=", "Equal", { metaKey: true }),
        key("down", "K", "KeyK", { ctrlKey: true }),
        key("down", "!", "Digit1", { shiftKey: true }),
        key("down", "@", "Digit2", { shiftKey: true }),
        key("down", "?", "Slash", { shiftKey: true }),
      ]);
    });
  });

  it("scrolls on desk:scroll from the parent only and reports desk:scroll-state", () => {
    const bridge = runBridge(cid("hero"));
    bridge.resize(300);
    const before = bridge.messages.length;
    bridge.message({}, { type: "desk:scroll", dy: 40 });
    bridge.message(bridge.parent, { type: "desk:scroll", dy: Number.NaN });
    expect(bridge.messages.slice(before)).toEqual([]);
    bridge.message(bridge.parent, { type: "desk:scroll", dy: 80 });
    expect(bridge.window["scrollY"]).toBe(80);
    expect(bridge.messages.slice(before)).toEqual([{ cardId: "hero", type: "desk:scroll-state", top: 80, max: 240 }]);
  });

  it("keeps slow scroll steps that Safari cuts to whole pixels", () => {
    const bridge = runBridge(cid("hero"));
    bridge.resize(300);
    bridge.window["scrollY"] = 100;
    bridge.window["scrollBy"] = ({ top }: { top: number }) => {
      bridge.window["scrollY"] = Math.max(0, Math.min(240, Math.trunc(Number(bridge.window["scrollY"]) + top)));
    };
    const scroll = (dy: number, steps: number) => {
      for (let i = 0; i < steps; i++) bridge.message(bridge.parent, { type: "desk:scroll", dy });
      return bridge.window["scrollY"];
    };
    expect(scroll(0.75, 8)).toBe(106);
    expect(scroll(-0.75, 8)).toBe(100);
    expect(scroll(500, 1)).toBe(240);
    expect(scroll(-1, 1)).toBe(239);
  });

  it("posts desk:height with the card id on start and on real growth", () => {
    vi.useFakeTimers();
    const bridge = runBridge(cid("hero"));
    bridge.resize(200);
    vi.advanceTimersByTime(OSCILLATION_WINDOW_MS + 1);
    bridge.resize(300);
    expect(bridge.heights()).toEqual([100, 200, 300]);
    expect(bridge.messages[0]).toEqual({ cardId: "hero", type: "desk:height", height: 100 });
  });

  it("freezes an A <-> B scrollbar flip at max(A, B) until the trailing measure", () => {
    vi.useFakeTimers();
    const bridge = runBridge(cid("hero"));
    bridge.resize(117);
    bridge.resize(100);
    bridge.resize(117);
    bridge.resize(100);
    expect(bridge.heights()).toEqual([100, 117]);
    bridge.drift(140);
    vi.advanceTimersByTime(TRAILING_MEASURE_MS);
    expect(bridge.heights()).toEqual([100, 117, 140]);
  });

  it("measures <body> rather than the viewport-sized <html>, so a card shrinks as well as grows", () => {
    vi.useFakeTimers();
    const body = { scrollHeight: 300, boxHeight: 280 };
    const bridge = runBridge(cid("hero"), body);
    expect(observed).toHaveLength(2);
    expect(observed[0]).toBe(bridge.root);
    expect(observed[1]).not.toBe(bridge.root);
    body.boxHeight = 420.2;
    bridge.resize(900);
    vi.advanceTimersByTime(OSCILLATION_WINDOW_MS + 1);
    body.scrollHeight = 120;
    body.boxHeight = 110;
    bridge.resize(900);
    expect(bridge.heights()).toEqual([300, 421, 120]);
  });

  it("re-measures when the document finishes loading", () => {
    vi.useFakeTimers();
    const body = { scrollHeight: 200, boxHeight: 0 };
    const bridge = runBridge(cid("hero"), body);
    body.scrollHeight = 260;
    windowEvents.get("load")?.({ source: null, data: null });
    expect(bridge.heights()).toEqual([200, 260]);
  });

  it("re-measures after the trailing delay to catch silent layout changes", () => {
    vi.useFakeTimers();
    const bridge = runBridge(cid("hero"));
    bridge.drift(180);
    vi.advanceTimersByTime(TRAILING_MEASURE_MS - 1);
    expect(bridge.heights()).toEqual([100]);
    vi.advanceTimersByTime(1);
    expect(bridge.heights()).toEqual([100, 180]);
  });

  it("exposes openLink and copyToClipboard as desk:open / desk:copy messages", () => {
    vi.useFakeTimers();
    const bridge = runBridge(cid("hero"));
    const desk = bridge.window["desk"];
    expect(bridge.window["openLink"]).toBeTypeOf("function");
    expect(bridge.window["copyToClipboard"]).toBeTypeOf("function");
    if (typeof desk !== "object" || desk === null || !("openLink" in desk) || !("copyToClipboard" in desk)) {
      throw new Error("bridge did not install window.desk");
    }
    if (typeof desk.openLink !== "function" || typeof desk.copyToClipboard !== "function") {
      throw new Error("window.desk helpers are not functions");
    }
    desk.openLink("https://example.com");
    desk.copyToClipboard("hello");
    expect(bridge.messages.slice(-2)).toEqual([
      { cardId: "hero", type: "desk:open", href: "https://example.com" },
      { cardId: "hero", type: "desk:copy", text: "hello" },
    ]);
  });

  it("exposes sendPrompt as a cleaned, bounded desk:send-prompt message and drops empty prompts", () => {
    vi.useFakeTimers();
    const bridge = runBridge(cid("hero"));
    const desk = bridge.window["desk"];
    const sendPrompt = bridge.window["sendPrompt"];
    if (typeof sendPrompt !== "function") throw new Error("bridge did not install window.sendPrompt");
    if (typeof desk !== "object" || desk === null || !("sendPrompt" in desk)) {
      throw new Error("bridge did not install window.desk.sendPrompt");
    }
    expect(desk.sendPrompt).toBe(sendPrompt);
    const sent = (): ReadonlyArray<unknown> =>
      bridge.messages.filter((m) => m["type"] === "desk:send-prompt").map((m) => m["text"]);
    sendPrompt("  Go deeper\u0000 on\u0007 B\u007f\u001f\n\tnext line\r  ");
    expect(bridge.messages.at(-1)).toEqual({
      cardId: "hero",
      type: "desk:send-prompt",
      text: "Go deeper on B\n\tnext line",
    });
    sendPrompt(42);
    expect(sent().at(-1)).toBe("42");
    expect(MAX_PROMPT_CHARS).toBe(4000);
    sendPrompt(`  ${"x".repeat(MAX_PROMPT_CHARS)}y`);
    expect(sent().at(-1)).toBe("x".repeat(MAX_PROMPT_CHARS));
    const before = sent().length;
    sendPrompt(" \n\u0000 ");
    sendPrompt("");
    expect(sent()).toHaveLength(before);
  });

  it("posts with explicit targetOrigin (never '*') and ignores parent messages from disallowed origins", () => {
    const bridge = runBridge(cid("hero"));
    expect(bridge.targetOrigins.length).toBeGreaterThan(0);
    expect(bridge.targetOrigins.every((origin) => origin === MAIN_ORIGIN)).toBe(true);
    expect(bridge.targetOrigins).not.toContain("*");
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true }, "https://evil.example");
    expect(bridge.root.style["cursor"]).toBeUndefined();
    bridge.message(bridge.parent, { type: "desk:inspect", enabled: true }, MAIN_ORIGIN);
    expect(bridge.root.style["cursor"]).toBe("crosshair");

    const multi = runBridge(cid("hero"), null, ["https://embed.example"]);
    expect(multi.targetOrigins).toEqual([MAIN_ORIGIN, "https://embed.example"]);
    multi.targetOrigins.length = 0;
    multi.message(multi.parent, { type: "desk:scroll", dy: 10 }, "https://embed.example");
    expect(multi.targetOrigins).toEqual(["https://embed.example"]);
  });
});

const listening: Array<Server> = [];

const serve = async (server: Server): Promise<string> => {
  listening.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

afterEach(async () => {
  await Promise.all(listening.splice(0).map((s) => new Promise((done) => s.close(done))));
});

describe("adapters/http/sandbox createSandboxServer", () => {
  const cards = new Map([["hero", htmlCard("<main>hero</main>")]]);
  const loads: Array<readonly [string, string | null, string]> = [];
  const deps = {
    mainOrigin: MAIN_ORIGIN,
    tailnetOnly: true,
    publicRead: "board" as const,
    loadCard: async (id: CardId, rev: string | null, board: BoardId) => {
      loads.push([id, rev, board]);
      if (id === "boom") throw new Error("disk on fire");
      return cards.get(id) ?? null;
    },
  };

  it("serves /s/:id with CSP, the requested palette, and the revision", async () => {
    const base = await serve(createSandboxServer(deps));
    const res = await fetch(`${base}/s/hero?palette=black&rev=3`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(sandboxCsp(MAIN_ORIGIN));
    expect(res.headers.get("content-security-policy")).toContain("; sandbox allow-scripts");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await res.text();
    expect(html).toContain(`<style id="desk-palette">${paletteCss("black")}</style>`);
    expect(html).toContain("<main>hero</main>");
    expect(loads.at(-1)).toEqual(["hero", "3", "main"]);
    expect((await fetch(`${base}/s/hero?board=retry-flow`)).status).toBe(200);
    expect(loads.at(-1)).toEqual(["hero", null, "retry-flow"]);
    const badBoard = await fetch(`${base}/s/hero?board=Bad%20Id`);
    expect([badBoard.status, await badBoard.text()]).toEqual([404, "not found"]);
    expect(loads.at(-1)).toEqual(["hero", null, "retry-flow"]);
    expect(await (await fetch(`${base}/s/hero?palette=bogus`)).text()).toContain(
      `<style id="desk-palette">${paletteCss("night")}</style>`,
    );
  });

  it("loads card assets from mainOrigin, or from the document's own origin when assetOrigin is empty", async () => {
    const loadCard = async () => htmlCard('<video src="/a/clip.mp4"></video>');
    const body = async (extra: { assetOrigin?: string }) =>
      (await fetch(`${await serve(createSandboxServer({ ...deps, ...extra, loadCard }))}/s/hero`)).text();
    expect(await body({})).toContain(`<video src="${MAIN_ORIGIN}/a/clip.mp4">`);
    expect(await body({ assetOrigin: "" })).toContain('<video src="/a/clip.mp4">');
  });

  it("answers health, 404s, 405s, and hides internal failures", async () => {
    const base = await serve(createSandboxServer(deps));
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/s/missing`)).status).toBe(404);
    const beforeInvalidPaths = loads.length;
    expect((await fetch(`${base}/s/BAD!`)).status).toBe(404);
    expect((await fetch(`${base}/s/%E0%A4%A`)).status).toBe(404);
    expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
    expect(loads).toHaveLength(beforeInvalidPaths);
    expect((await fetch(`${base}/s/hero`, { method: "POST" })).status).toBe(405);
    const boom = await fetch(`${base}/s/boom`);
    expect(boom.status).toBe(500);
    expect(await boom.text()).toBe("internal error");
  });

  it("rejects non-tailnet clients when tailnetOnly is set", async () => {
    const server = createSandboxServer(deps);
    const [socket, client] = duplexPair();
    Object.defineProperty(socket, "remoteAddress", { value: "203.0.113.9" });
    server.emit("connection", socket);
    client.setEncoding("utf8");
    client.write("GET /s/hero HTTP/1.1\r\nHost: sandbox\r\nConnection: close\r\n\r\n");
    let raw = "";
    for await (const chunk of client) raw += String(chunk);
    expect(raw).toMatch(/^HTTP\/1\.1 401 /);
    expect(raw).toContain("tailnet or loopback only");
  });

  it("enforces signed render tokens on /s/:id when publicRead is off while keeping /health public", async () => {
    let nowMs = 10_000;
    const codec = createRenderTokenCodec({ ttlMs: 60_000, now: () => nowMs });
    const base = await serve(
      createSandboxServer({
        mainOrigin: MAIN_ORIGIN,
        tailnetOnly: false,
        allowedParentOrigins: ["https://embed.example"],
        verifyRenderToken: codec.verify,
        loadCard: async (id) => cards.get(id) ?? null,
      }),
    );

    const health = await fetch(`${base}/health`);
    expect([health.status, await health.text()]).toEqual([200, "ok"]);
    expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    expect(health.headers.get("x-frame-options")).toBe("DENY");

    const unauth = await fetch(`${base}/s/hero`);
    expect([unauth.status, await unauth.text(), unauth.headers.get("cache-control")]).toEqual([
      401,
      "unauthorized",
      "no-store",
    ]);
    expect(bridgeJs(cid("hero"), "http://a</script>")).toContain("\\u003c/script>");
    expect(paletteSwitchJs("http://a</script>")).toContain("\\u003c/script>");
    expect((await fetch(`${base}/s/hero?rt=forged.token`)).status).toBe(401);

    const otherBoardToken = codec.sign({ boardId: "side" as BoardId, cardId: cid("hero") });
    expect((await fetch(`${base}/s/hero?rt=${otherBoardToken}`)).status).toBe(401);

    const revScopedToken = codec.sign({ boardId: "main" as BoardId, cardId: cid("hero"), rev: "sha1" });
    expect((await fetch(`${base}/s/hero?rev=sha2&rt=${revScopedToken}`)).status).toBe(401);
    expect((await fetch(`${base}/s/hero?rev=sha1&rt=${revScopedToken}`)).status).toBe(200);

    const validToken = codec.sign({ boardId: "main" as BoardId, cardId: cid("hero") });
    const ok = await fetch(`${base}/s/hero?rt=${validToken}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-cache");
    expect(ok.headers.get("content-security-policy")).toContain(`frame-ancestors ${MAIN_ORIGIN} https://embed.example`);
    const html = await ok.text();
    expect(html).toContain(JSON.stringify([MAIN_ORIGIN, "https://embed.example"]));
    expect(html).not.toContain('parent.postMessage(Object.assign({ cardId }, msg), "*")');

    nowMs += 60_000;
    expect((await fetch(`${base}/s/hero?rt=${validToken}`)).status).toBe(401);

    const noVerifier = await serve(
      createSandboxServer({ mainOrigin: MAIN_ORIGIN, tailnetOnly: false, loadCard: async () => htmlCard("x") }),
    );
    expect((await fetch(`${noVerifier}/s/hero?rt=${validToken}`)).status).toBe(401);
  });
});

describe("adapters/http/sandbox rendered-document cache", () => {
  const cacheServer = async (initial: SandboxCard) => {
    const state = { card: initial };
    const base = await serve(
      createSandboxServer({
        mainOrigin: MAIN_ORIGIN,
        tailnetOnly: false,
        publicRead: "board",
        loadCard: async () => state.card,
      }),
    );
    const get = async (query = "", headers: Record<string, string> = {}) => {
      const res = await fetch(`${base}/s/hero${query}`, { headers });
      return { res, text: await res.text(), cache: res.headers.get("x-desk-cache"), etag: res.headers.get("etag") };
    };
    return { state, get };
  };

  it("sends a strong ETag with no-cache, reuses the render, and answers 304 for a matching If-None-Match", async () => {
    const { get } = await cacheServer(htmlCard("<main>hero</main>"));
    const first = await get();
    expect([first.res.status, first.cache]).toEqual([200, "miss"]);
    expect(first.etag).toMatch(/^"[\w-]{22}"$/);
    expect(first.res.headers.get("cache-control")).toBe("no-cache");
    const again = await get();
    expect([again.cache, again.etag, again.text]).toEqual(["hit", first.etag, first.text]);
    const notModified = await get("", { "if-none-match": `"stale", W/${String(first.etag)}` });
    expect([notModified.res.status, notModified.text, notModified.etag]).toEqual([304, "", first.etag]);
    expect(notModified.res.headers.get("content-security-policy")).toBe(sandboxCsp(MAIN_ORIGIN));
    expect(notModified.res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(notModified.res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(notModified.res.headers.get("cache-control")).toBe("no-cache");
    expect(notModified.res.headers.get("content-type")).toBeNull();
    const changed = await get("", { "if-none-match": '"stale"' });
    expect([changed.res.status, changed.text]).toEqual([200, first.text]);
  });

  it("renders afresh whenever the palette or any card input changes, and never serves a stale document", async () => {
    const original = htmlCard("<main>hero</main>");
    const { state, get } = await cacheServer(original);
    const seen = new Set([(await get()).etag]);
    const variants: ReadonlyArray<readonly [string, SandboxCard, boolean]> = [
      ["?palette=black", original, true],
      ["", { ...original, content: "<main>edited</main>" }, true],
      ["", { ...original, title: "Hero" }, false],
      ["", { ...original, kits: ["issues"] }, true],
      ["", { ...original, meta: { language: "ts" } }, false],
      ["", { ...original, kind: "md" }, true],
    ];
    for (const [query, card, newBytes] of variants) {
      state.card = card;
      const res = await get(query);
      expect(res.cache).toBe("miss");
      expect(seen.has(res.etag)).toBe(!newBytes);
      seen.add(res.etag);
    }
    state.card = { ...original, content: "<main>edited</main>" };
    expect((await get()).text).toContain("<main>edited</main>");
    state.card = original;
    expect((await get()).cache).toBe("hit");
  });

  it("keeps the 128 most recent documents and skips documents over 16 MiB", async () => {
    const { state, get } = await cacheServer(htmlCard("doc-0"));
    for (let i = 0; i <= 128; i += 1) {
      state.card = htmlCard(`doc-${i}`);
      await get();
    }
    state.card = htmlCard("doc-1");
    expect((await get()).cache).toBe("hit");
    state.card = htmlCard("doc-0");
    expect((await get()).cache).toBe("miss");
    state.card = htmlCard("x".repeat(2 * 1024 * 1024));
    await get();
    expect((await get()).cache).toBe("hit");
    state.card = htmlCard("x".repeat(16 * 1024 * 1024));
    await get();
    expect((await get()).cache).toBe("miss");
  });

  it("keeps two Cards apart when they share a history revision and their bodies are the same length", async () => {
    const base = await serve(
      createSandboxServer({
        mainOrigin: MAIN_ORIGIN,
        tailnetOnly: false,
        publicRead: "board",
        loadCard: async (id) => ({
          ...htmlCard(id === "one" ? "<p>first</p>" : "<p>other</p>"),
          id,
          version: "abc1234",
        }),
      }),
    );
    const page = async (id: string) => (await fetch(`${base}/s/${id}?rev=abc1234`)).text();
    expect(await page("one")).toContain("<p>first</p>");
    expect(await page("two")).toContain("<p>other</p>");
  });

  it("uses versioned render keys without rehashing body and negotiates br/gzip on /s/:id", async () => {
    const versioned: SandboxCard = { ...htmlCard("<main>hero v1</main>"), version: "ver-1" };
    const { state, get } = await cacheServer(versioned);
    const first = await get();
    expect(first.cache).toBe("miss");
    expect((await get()).cache).toBe("hit");

    state.card = { ...versioned, content: "<main>hero v2</main>", version: "ver-2" };
    const v2 = await get();
    expect(v2.cache).toBe("miss");
    expect(v2.text).toContain("hero v2");

    state.card = { ...versioned, content: "<main>hero v2 extended</main>", version: "ver-2" };
    expect((await get()).cache).toBe("miss");

    const base = await serve(
      createSandboxServer({
        mainOrigin: MAIN_ORIGIN,
        tailnetOnly: false,
        publicRead: "board",
        loadCard: async () => versioned,
      }),
    );
    const rawGet = (headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>(
        (done, fail) => {
          const req = httpRequest(`${base}/s/hero`, { method: "GET", headers }, (res) => {
            const chunks: Array<Buffer> = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () =>
              done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
            );
          });
          req.on("error", fail);
          req.end();
        },
      );
    const br = await rawGet({ "accept-encoding": "gzip, br" });
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers["vary"]).toBe("Accept-Encoding");
    expect(brotliDecompressSync(br.body).toString("utf8")).toContain("<main>hero v1</main>");

    const gz = await rawGet({ "accept-encoding": "gzip" });
    expect(gz.status).toBe(200);
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(gz.body).toString("utf8")).toContain("<main>hero v1</main>");

    const notMod = await rawGet({ "accept-encoding": "br", "if-none-match": String(br.headers["etag"]) });
    expect(notMod.status).toBe(304);
    expect(notMod.headers["content-encoding"]).toBeUndefined();
    expect(notMod.headers["vary"]).toBe("Accept-Encoding");
  });

  it("derives loopback and same-host Tailscale/proxy parent origins without trusting Origin/Referer", async () => {
    const fakeReq = (headers: Record<string, string | Array<string> | undefined>, remoteAddress?: string) => ({
      headers,
      socket: { remoteAddress },
    });

    expect(
      requestParentOrigins(
        fakeReq({ host: "devhost.tail9e2271.ts.net:4243", "x-forwarded-proto": "https, http" }, "::ffff:127.0.0.1"),
        { mainOrigin: "http://127.0.0.1:4242" },
      ),
    ).toEqual(["http://localhost:4242", "https://devhost.tail9e2271.ts.net:4242", "https://devhost.tail9e2271.ts.net"]);

    expect(
      requestParentOrigins(fakeReq({ host: "devhost.tail9e2271.ts.net:4243", "x-forwarded-proto": ["https"] }, "::1"), {
        mainOrigin: "http://127.0.0.1:4242",
      }),
    ).toContain("https://devhost.tail9e2271.ts.net:4242");

    expect(
      requestParentOrigins(
        fakeReq(
          {
            host: "100.80.1.2:4243",
            "x-forwarded-host": "evil.example:4243",
            "x-forwarded-proto": "https",
            origin: "https://evil.example",
            referer: "https://evil.example/page",
          },
          "100.80.1.9",
        ),
        { mainOrigin: "http://127.0.0.1:4242" },
      ),
    ).toEqual(["http://localhost:4242", "http://100.80.1.2:4242"]);

    expect(
      requestParentOrigins(fakeReq({ host: "100.80.1.2:4243", "x-forwarded-proto": "https" }, "127.0.0.1"), {
        mainOrigin: "http://desk.tail1234.ts.net:4242",
        allowedParentOrigins: ["https://embed.example"],
      }),
    ).toEqual(["https://embed.example"]);

    expect(
      requestParentOrigins(
        fakeReq(
          { host: "internal:4243", "x-forwarded-host": "proxy.example:4243", "x-forwarded-proto": "https" },
          "10.0.0.2",
        ),
        { mainOrigin: "https://desk.example", trustProxy: true, allowedParentOrigins: ["https://embed.example"] },
      ),
    ).toEqual(["https://embed.example", "https://proxy.example"]);

    expect(requestParentOrigins(fakeReq({ host: "evil/path" }, "127.0.0.1"), { mainOrigin: "not-a-url" })).toEqual([]);
    expect(
      requestParentOrigins(fakeReq({ host: "bad host/path" }, "127.0.0.1"), {
        mainOrigin: "http://desk.tail1234.ts.net:4242",
        trustProxy: true,
      }),
    ).toEqual([]);
    expect(
      requestParentOrigins(fakeReq({ "x-forwarded-proto": "https" }), {
        mainOrigin: "http://desk.tail1234.ts.net:4242",
        trustProxy: true,
      }),
    ).toEqual([]);

    const base = await serve(
      createSandboxServer({
        mainOrigin: "http://127.0.0.1:4242",
        tailnetOnly: false,
        publicRead: "board",
        loadCard: async () => htmlCard("<main>tailscale card</main>"),
      }),
    );
    const res = await new Promise<{ status: number; csp: string; body: string }>((done, fail) => {
      const req = httpRequest(
        `${base}/s/hero`,
        {
          method: "GET",
          headers: { host: "devhost.tail9e2271.ts.net:4243", "x-forwarded-proto": "https" },
        },
        (reply) => {
          const chunks: Array<Buffer> = [];
          reply.on("data", (c: Buffer) => chunks.push(c));
          reply.on("end", () =>
            done({
              status: reply.statusCode ?? 0,
              csp: String(reply.headers["content-security-policy"] ?? ""),
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", fail);
      req.end();
    });
    expect(res.status).toBe(200);
    expect(res.csp).toContain(
      "frame-ancestors http://127.0.0.1:4242 http://localhost:4242 https://devhost.tail9e2271.ts.net:4242",
    );
    expect(res.csp).toContain("img-src https: http://127.0.0.1:4242 http://localhost:4242");
    expect(res.body).toContain("https://devhost.tail9e2271.ts.net:4242");
  });

  it("picks matching location.ancestorOrigins[0] as initial bridge targetOrigin when multiple origins are allowed", () => {
    const posted: Array<readonly [unknown, string]> = [];
    const code = bridgeJs(cid("hero"), "http://127.0.0.1:4242", ["https://devhost.tail9e2271.ts.net:4242"]);
    const win = {
      document: {
        readyState: "complete",
        body: { scrollHeight: 420, getBoundingClientRect: () => ({ height: 420 }), children: [] },
        documentElement: { scrollHeight: 420, clientHeight: 420 },
        addEventListener: () => {},
        querySelectorAll: () => [],
      },
      location: { ancestorOrigins: ["https://devhost.tail9e2271.ts.net:4242"] },
      parent: { postMessage: (msg: unknown, target: string) => posted.push([msg, target]) },
      addEventListener: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
      requestAnimationFrame: (fn: () => void) => {
        fn();
        return 0;
      },
      ResizeObserver: class {
        observe() {}
      },
      MutationObserver: class {
        observe() {}
      },
    };
    runInNewContext(code, { ...win, window: win });
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.every(([, target]) => target === "https://devhost.tail9e2271.ts.net:4242")).toBe(true);
  });
});

describe("adapters/http/sandbox externalized immutable assets (?assets=external)", () => {
  it("keeps default /s/:id inline and serves externalized immutable /s/_assets/* when opted in", async () => {
    const cards = new Map([
      [
        "html-kit",
        {
          ...htmlCard("<main>hello kit</main>"),
          id: cid("html-kit"),
          kits: ["issues", "slides"] as const,
        },
      ],
      [
        "md-card",
        {
          id: cid("md-card"),
          kind: "md" as const,
          content: "# Heading\n\nBody text",
          version: "v1",
        },
      ],
      [
        "trace-card",
        {
          id: cid("trace-card"),
          kind: "trace" as const,
          content: JSON.stringify({ steps: [{ kind: "prompt", title: "go" }] }),
          version: "v1",
        },
      ],
      [
        "plain-html",
        {
          id: cid("plain-html"),
          kind: "html" as const,
          content: "<main>no kits</main>",
          version: "v1",
        },
      ],
      [
        "shader-card",
        {
          id: cid("shader-card"),
          kind: "shader" as const,
          content: "void mainImage(out vec4 c, in vec2 u) { c = vec4(1.0); }",
          version: "v1",
        },
      ],
    ]);
    const base = await serve(
      createSandboxServer({
        mainOrigin: "http://127.0.0.1:4242",
        tailnetOnly: false,
        publicRead: "board",
        loadCard: async (id) => cards.get(id) ?? null,
      }),
    );

    const inlineRes = await fetch(`${base}/s/html-kit`);
    expect(inlineRes.status).toBe(200);
    const inlineHtml = await inlineRes.text();
    expect(inlineHtml).not.toContain("/s/_assets/");
    expect(inlineRes.headers.get("content-security-policy")).not.toContain(base);

    const extRes = await fetch(`${base}/s/html-kit?assets=external`);
    expect(extRes.status).toBe(200);
    const extHtml = await extRes.text();
    expect(extHtml.length).toBeLessThan(inlineHtml.length);
    expect(extRes.headers.get("content-security-policy")).toContain(`script-src 'unsafe-inline' ${base}`);
    expect(extRes.headers.get("content-security-policy")).toContain(`style-src 'unsafe-inline' ${base}`);
    expect(extHtml).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(extHtml).toContain('<script id="desk-boot" type="application/json">');
    expect(extHtml).toContain(`<link rel="stylesheet" href="${base}/s/_assets/html-kit.`);
    expect(extHtml).toContain(`<link rel="stylesheet" href="${base}/s/_assets/kit-issues.`);
    expect(extHtml).toContain(`<link rel="stylesheet" href="${base}/s/_assets/kit-slides.`);
    expect(extHtml).toContain(`<script src="${base}/s/_assets/kit-slides.`);
    expect(extHtml).toContain(`<script src="${base}/s/_assets/bridge.`);
    expect(extHtml).toContain(`<script src="${base}/s/_assets/palette-switch.`);
    expect(extHtml).not.toContain("fallow");

    const assetUrls = [...extHtml.matchAll(/https?:\/\/[^"'\s]+\/s\/_assets\/[a-z0-9._-]+/g)].map((m) => m[0]);
    expect(assetUrls.length).toBeGreaterThanOrEqual(5);
    for (const url of assetUrls) {
      const assetRes = await fetch(url, { headers: { "Accept-Encoding": "gzip" } });
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toBe(
        url.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
      );
      expect(assetRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(assetRes.headers.get("access-control-allow-origin")).toBe("*");
      expect(assetRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(assetRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(assetRes.headers.get("vary")).toBe("Accept-Encoding");
      expect((await assetRes.text()).length).toBeGreaterThan(0);
      const etag = assetRes.headers.get("etag");
      expect(etag).toBeTruthy();
      const condRes = await fetch(url, { headers: { "If-None-Match": etag! } });
      expect(condRes.status).toBe(304);
    }

    const plainHtml = await (await fetch(`${base}/s/plain-html?assets=external`)).text();
    expect(plainHtml).toContain("/s/_assets/html-kit.");
    expect(plainHtml).not.toContain("/s/_assets/kit-");
    const mdHtml = await (await fetch(`${base}/s/md-card?assets=external`)).text();
    expect(mdHtml).toContain("/s/_assets/rich-card.");
    expect(mdHtml).not.toContain("/s/_assets/html-kit.");
    const traceHtml = await (await fetch(`${base}/s/trace-card?assets=external`)).text();
    expect(traceHtml).toContain("/s/_assets/trace-card.");
    const shaderHtml = await (await fetch(`${base}/s/shader-card?assets=external`)).text();
    expect(shaderHtml).toMatch(/<\/style><script id="desk-boot"/);
    expect(shaderHtml).not.toContain("/s/_assets/rich-card.");
    expect(shaderHtml).not.toContain("/s/_assets/trace-card.");

    const missing = await fetch(`${base}/s/_assets/does-not-exist.js`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("asset not found");
    const bridgePath = new URL(assetUrls.find((u) => u.includes("/bridge."))!).pathname;
    expect((await fetch(`${base}/prefix${bridgePath}`)).status).toBe(404);
    expect((await fetch(`${base}${bridgePath}/extra`)).status).toBe(404);
    expect((await fetch(`${base}/s/_assets/nested/file.js`)).status).toBe(404);
    expect((await fetch(`${base}/s/_assets/BAD!NAME.js`)).status).toBe(404);

    const bridgeUrl = assetUrls.find((u) => u.includes("/bridge."))!;
    const paletteUrl = assetUrls.find((u) => u.includes("/palette-switch."))!;
    const bridgeCode = await (await fetch(bridgeUrl)).text();
    const paletteCode = await (await fetch(paletteUrl)).text();
    const bootJson = /<script id="desk-boot" type="application\/json">([^<]+)<\/script>/.exec(extHtml)?.[1] ?? "";
    const posted: Array<unknown> = [];
    const paletteEl = { textContent: "" };
    const listeners = new Map<string, (ev: unknown) => void>();
    const win = {
      document: {
        readyState: "complete",
        getElementById: (id: string) =>
          id === "desk-boot" ? { textContent: bootJson } : id === "desk-palette" ? paletteEl : null,
        body: { scrollHeight: 300, getBoundingClientRect: () => ({ height: 300 }), children: [] },
        documentElement: { scrollHeight: 300, clientHeight: 300 },
        addEventListener: () => {},
        querySelectorAll: () => [],
      },
      location: { ancestorOrigins: ["http://127.0.0.1:4242"] },
      parent: { postMessage: (msg: unknown) => posted.push(msg) },
      addEventListener: (ev: string, fn: (e: unknown) => void) => listeners.set(ev, fn),
      setTimeout: () => 0,
      clearTimeout: () => {},
      ResizeObserver: class {
        observe() {}
      },
      MutationObserver: class {
        observe() {}
      },
    };
    runInNewContext(bridgeCode, { ...win, window: win });
    runInNewContext(paletteCode, { ...win, window: win });
    expect(posted).toContainEqual({ cardId: "html-kit", type: "desk:height", height: 300 });
    listeners.get("message")?.({
      source: win.parent,
      origin: "http://127.0.0.1:4242",
      data: { type: "desk:palette", palette: "light" },
    });
    expect(paletteEl.textContent).toContain("--ground-light");
  });
});
