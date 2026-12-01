import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { duplexPair } from "node:stream";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cid } from "../../../test/fakes.ts";
import type { CardId } from "../../domain/board.ts";
import {
  ARROW_DEFS,
  CDN_ALLOWLIST,
  OSCILLATION_WINDOW_MS,
  PALETTE_TOKENS,
  TRAILING_MEASURE_MS,
  bridgeJs,
  createSandboxServer,
  paletteCss,
  paletteSwitchJs,
  renderSandboxDocument,
  sandboxCsp,
  type SandboxCard,
} from "./sandbox.ts";

const MAIN_ORIGIN = "http://desk.tail1234.ts.net:4242";

describe("adapters/http/sandbox sandboxCsp", () => {
  it("allows only inline + allowlisted scripts, no network reads, and main-origin media", () => {
    const directives = new Map(
      sandboxCsp(MAIN_ORIGIN)
        .split("; ")
        .map((d) => [d.slice(0, d.indexOf(" ")), d.slice(d.indexOf(" ") + 1)]),
    );
    expect(directives.get("default-src")).toBe("'none'");
    expect(directives.get("script-src")).toBe(`'unsafe-inline' ${CDN_ALLOWLIST.join(" ")}`);
    expect(directives.get("style-src")).toBe("'unsafe-inline' https://fonts.googleapis.com");
    expect(directives.get("img-src")).toContain(MAIN_ORIGIN);
    expect(directives.get("media-src")).toContain(MAIN_ORIGIN);
    expect(directives.get("connect-src")).toBe("'none'");
    expect(CDN_ALLOWLIST).toEqual([
      "https://cdn.jsdelivr.net",
      "https://unpkg.com",
      "https://esm.sh",
      "https://fonts.googleapis.com",
      "https://fonts.gstatic.com",
    ]);
  });
});

describe("adapters/http/sandbox palettes", () => {
  it("mirrors the tri-site ruleset color tokens exactly", () => {
    const rules: { tokens: { colors: Record<string, string> } } = JSON.parse(
      readFileSync(new URL("../../../rules/tri-site.rules.json", import.meta.url), "utf8"),
    );
    expect(PALETTE_TOKENS).toEqual(rules.tokens.colors);
  });

  it("maps each surface palette onto --desk-* roles", () => {
    expect(paletteCss("night")).toContain("--desk-ground:var(--night)");
    expect(paletteCss("night")).toContain("color-scheme:dark");
    expect(paletteCss("black")).toContain("--desk-ground:var(--void)");
    expect(paletteCss("black")).toContain("--desk-rule:var(--void-rule)");
    expect(paletteCss("light")).toContain("--desk-ground:var(--ground-light)");
    expect(paletteCss("light")).toContain("--desk-mark:var(--mark-human-light)");
    expect(paletteCss("light")).toContain("color-scheme:light");
    const peach = paletteCss("peach");
    expect(peach).toContain("--ground-peach:#faf2e9");
    expect(peach).toContain("--desk-ground:var(--ground-peach)");
    expect(peach).toContain("--desk-surface:var(--surface-peach)");
    expect(peach).toContain("--desk-ink:var(--ink-peach)");
    expect(peach).toContain("--desk-soft:var(--soft-peach)");
    expect(peach).toContain("--desk-rule:var(--rule-peach)");
    expect(peach).toContain("--desk-accent:var(--blue)");
    expect(peach).toContain("--desk-mark:var(--mark-human-light)");
    expect(peach).toContain("color-scheme:light");
  });

  it("aliases T3 Code theme variables onto the active Desk roles", () => {
    for (const palette of ["light", "peach", "black", "night"] as const) {
      const css = paletteCss(palette);
      expect(css).toContain("--background:var(--desk-ground)");
      expect(css).toContain("--card:var(--desk-surface)");
      expect(css).toContain("--card-foreground:var(--desk-ink)");
      expect(css).toContain("--border:var(--desk-rule)");
      expect(css).toContain("--muted-foreground:var(--desk-soft)");
      expect(css).toContain("--radius:3px");
      expect(css).toMatch(/--font-mono:[^;]*monospace/);
    }
  });
});

const htmlCard = (content: string, kind: SandboxCard["kind"] = "html"): SandboxCard => ({
  id: cid("hero"),
  kind,
  content,
});

describe("adapters/http/sandbox renderSandboxDocument", () => {
  it("wraps an HTML fragment with palette, bridge, and #arrow defs", () => {
    const doc = renderSandboxDocument(htmlCard("<main>hi</main>"), "black");
    expect(doc).toMatch(/^<!doctype html><html><head><meta charset="utf-8">/);
    expect(doc).toContain("--desk-ground:var(--void)");
    expect(doc).toContain('const cardId = "hero";');
    expect(doc).toContain(`<body>${ARROW_DEFS}<main>hi</main></body>`);
  });

  it("splices the prelude into a full HTML document", () => {
    const doc = renderSandboxDocument(
      htmlCard('<!doctype html><html lang="en"><head><title>t</title></head><body class="x"><p>a</p></body></html>'),
      "night",
    );
    expect(doc).toMatch(/^<!doctype html><html lang="en"><head><meta charset="utf-8">.*<title>t<\/title>/s);
    expect(doc).toContain(`<body class="x">${ARROW_DEFS}<p>a</p>`);
    const headless = renderSandboxDocument(htmlCard("<html><p>a</p></html>"), "night");
    expect(headless).toMatch(/^<html><head><meta charset="utf-8">.*<\/head><p>a<\/p><\/html><svg/s);
  });

  it("renders non-HTML kinds as escaped text", () => {
    const doc = renderSandboxDocument(htmlCard("<script>alert('x')</script> & \"q\"", "md"), "light");
    expect(doc).toContain(
      '<pre class="desk-text">&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;q&quot;</pre>',
    );
  });
});

interface BridgeHarness {
  readonly heights: () => ReadonlyArray<number>;
  readonly messages: Array<Record<string, unknown>>;
  /** Changes the document height and fires the ResizeObserver callback. */
  readonly resize: (height: number) => void;
  /** Changes the height without a ResizeObserver callback (e.g. a late font swap). */
  readonly drift: (height: number) => void;
  readonly window: Record<string, unknown>;
}

const runBridge = (cardId: CardId): BridgeHarness => {
  const messages: Array<Record<string, unknown>> = [];
  let height = 100;
  let onResize = (): void => undefined;
  const window: Record<string, unknown> = {};
  runInNewContext(bridgeJs(cardId), {
    parent: { postMessage: (msg: Record<string, unknown>) => messages.push(msg) },
    document: {
      documentElement: {
        get scrollHeight() {
          return height;
        },
      },
      body: null,
      readyState: "complete",
      addEventListener: () => undefined,
    },
    window,
    ResizeObserver: class {
      constructor(callback: () => void) {
        onResize = callback;
      }
      observe(): void {}
    },
    Element: class {},
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Object,
    String,
  });
  return {
    messages,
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
  it("swaps the #desk-palette sheet on desk:palette from the parent only", () => {
    const parent = {};
    const sheet = { textContent: paletteCss("night") };
    let onMessage = (_event: { source: unknown; data: unknown }): void => undefined;
    runInNewContext(paletteSwitchJs(), {
      parent,
      Object,
      addEventListener: (_type: string, fn: typeof onMessage) => {
        onMessage = fn;
      },
      document: { getElementById: (id: string) => (id === "desk-palette" ? sheet : null) },
    });
    onMessage({ source: {}, data: { type: "desk:palette", palette: "light" } });
    expect(sheet.textContent).toBe(paletteCss("night"));
    onMessage({ source: parent, data: { type: "desk:palette", palette: "toString" } });
    expect(sheet.textContent).toBe(paletteCss("night"));
    onMessage({ source: parent, data: { type: "desk:palette", palette: "light" } });
    expect(sheet.textContent).toBe(paletteCss("light"));
  });
});

describe("adapters/http/sandbox bridge", () => {
  afterEach(() => {
    vi.useRealTimers();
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
  const loads: Array<readonly [string, string | null]> = [];
  const deps = {
    mainOrigin: MAIN_ORIGIN,
    tailnetOnly: true,
    loadCard: async (id: CardId, rev: string | null) => {
      loads.push([id, rev]);
      if (id === "boom") throw new Error("disk on fire");
      return cards.get(id) ?? null;
    },
  };

  it("serves /s/:id with CSP, the requested palette, and the revision", async () => {
    const base = await serve(createSandboxServer(deps));
    const res = await fetch(`${base}/s/hero?palette=black&rev=3`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(sandboxCsp(MAIN_ORIGIN));
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await res.text();
    expect(html).toContain("--desk-ground:var(--void)");
    expect(html).toContain("<main>hero</main>");
    expect(loads.at(-1)).toEqual(["hero", "3"]);
    expect(await (await fetch(`${base}/s/hero?palette=bogus`)).text()).toContain("--desk-ground:var(--night)");
  });

  it("answers health, 404s, 405s, and hides internal failures", async () => {
    const base = await serve(createSandboxServer(deps));
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/s/missing`)).status).toBe(404);
    expect((await fetch(`${base}/s/BAD!`)).status).toBe(404);
    expect((await fetch(`${base}/s/%E0%A4%A`)).status).toBe(404);
    expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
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
  });
});
