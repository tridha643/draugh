import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber, Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { CardId, InstanceId, MarkId, baseVersionOf } from "../../domain/board-ids.ts";
import { TweetId } from "../../domain/tweet-ref.ts";
import type { CardRecord } from "../../domain/board.ts";
import type { MarkRecord } from "../../domain/mark-record.ts";
import { makeFakeBoardStore } from "../../../test/fakes.ts";
import type { CaptureServiceShape } from "../../ports/capture.ts";
import { cardMarkup, cropBoxOf, markCropJob, markOverlaySvg, type RenderJob } from "./mark-crop.ts";
import {
  createPooledPageRenderer,
  installCaptureRouteGuard,
  isAllowedCaptureUrl,
  launchPlaywright,
  type CaptureBrowser,
  type CaptureRoute,
  type PageRenderer,
} from "./page-renderer.ts";
import { createCardFonts } from "./card-fonts.ts";
import { makeCaptureService } from "./capture.ts";
import { TRACE_CARD_CSS } from "../card-render/trace-card.ts";
import { X_PROFILE_FILES, copyXProfile, type XShot } from "./x-snapshot.ts";

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
const bytes = (label: string): Uint8Array => new TextEncoder().encode(label);
const decode = (data: Uint8Array): string => new TextDecoder().decode(data);

const card = (overrides: Partial<CardRecord> = {}): CardRecord => ({
  id: Schema.decodeSync(CardId)("welcome"),
  kind: "html",
  title: "Welcome",
  content: "<!doctype html><html><head><title>w</title></head><body><main>hi</main></body></html>",
  frame: { x: 100, y: 200, w: 320.5, h: 240, zIndex: 0 },
  baseVersion: baseVersionOf("x"),
  rev: 1,
  seq: 1,
  author: Schema.decodeSync(InstanceId)("codex@vps-1"),
  updatedAt: "2026-01-15T10:00:00.000Z",
  ...overrides,
});

const board = (cards: CardRecord[] = []) => run(makeFakeBoardStore({ cards, palette: "black" }).shape.snapshot());

const mark: MarkRecord = {
  id: Schema.decodeSync(MarkId)("m1"),
  seq: 2,
  author: Schema.decodeSync(InstanceId)("tri@mac"),
  status: "open",
  text: "tighten",
  target: { cardId: Schema.decodeSync(CardId)("welcome"), x: 150, y: 250, w: 100, h: 40 },
  anchor: { x: 260, y: 250 },
  strokes: [
    {
      id: "s1",
      points: [
        { x: 150, y: 250, pressure: 0.5 },
        { x: 200, y: 260, pressure: 0.7 },
      ],
      size: 4,
    },
    { id: "s2", points: [], size: 2 },
  ],
  shapes: [
    { id: "r1", shape: "rect", x: 250, y: 290, w: -100, h: -40, seed: 1, hachure: true },
    { id: "e1", shape: "ellipse", x: 150, y: 250, w: 100, h: 40, seed: 2, hachure: false },
    { id: "l1", shape: "line", x: 150, y: 250, w: 10, h: 0, seed: 3, hachure: false },
    { id: "a1", shape: "arrow", x: 150, y: 250, w: 0, h: 10, seed: 4, hachure: false },
  ],
  replies: [],
  createdAt: "2026-01-15T10:00:00.000Z",
  resolvedAt: null,
};

const gatedRenderer = () => {
  const jobs: RenderJob[] = [];
  const pending: Array<() => void> = [];
  const waiters: Array<{ readonly n: number; readonly resolve: () => void }> = [];
  const renderer: PageRenderer = {
    render: (job) =>
      new Promise((resolve) => {
        jobs.push(job);
        pending.push(() => resolve(bytes(`png:${job.width}x${job.height}`)));
        for (const w of waiters.filter((w) => jobs.length >= w.n)) w.resolve();
      }),
  };
  const started = (n: number) =>
    new Promise<void>((resolve) => (jobs.length >= n ? resolve() : waiters.push({ n, resolve })));
  const release = () => {
    for (const done of pending.splice(0)) done();
  };
  return { renderer, jobs, started, release };
};

describe("adapters/chromium/capture", () => {
  it("renders a card at its frame size and reports ready again afterwards", async () => {
    const gate = gatedRenderer();
    const launches: number[] = [];
    const capture: CaptureServiceShape = await run(
      makeCaptureService({ launch: async () => (launches.push(1), gate.renderer) }),
    );
    expect(await run(capture.status())).toBe("ready");
    const fiber = Effect.runFork(capture.renderCard(card(), "night"));
    await gate.started(1);
    gate.release();
    expect(decode(await run(Fiber.join(fiber)))).toBe("png:321x240");
    expect(gate.jobs[0]?.html).toContain("--desk-ground:var(--night)");
    expect(gate.jobs[0]?.html).toContain("--color-background-primary:var(--night)");
    expect(await run(capture.status())).toBe("ready");
    expect(launches).toHaveLength(1);
  });

  it("shrinks the whole page for a smaller snapshot instead of narrowing its layout", async () => {
    const jobs: RenderJob[] = [];
    const capture = await run(
      makeCaptureService({ launch: async () => ({ render: async (job) => (jobs.push(job), bytes("png")) }) }),
    );
    await run(capture.renderCard(card(), "night", 0.5));
    expect(jobs).toMatchObject([{ width: 81, height: 60 }]);
    expect(jobs[0]?.html).toContain("transform:scale(0.25)");
    expect(jobs[0]?.html).toContain("width:320.5px;height:240px");
    await run(capture.renderCard(card(), "night", 2));
    expect(jobs[1]).toMatchObject({ width: 321, height: 240, html: await cardMarkup(card(), "night") });
  });

  it("runs at most two renders at once and reports busy while the pool is full", async () => {
    const gate = gatedRenderer();
    const capture = await run(makeCaptureService({ launch: async () => gate.renderer }));
    const fibers = [1, 2, 3].map(() => Effect.runFork(capture.renderCard(card(), "light")));
    await gate.started(2);
    expect(await run(capture.status())).toBe("busy");
    expect(gate.jobs).toHaveLength(2);

    gate.release();
    await gate.started(3);
    expect(gate.jobs).toHaveLength(3);
    gate.release();
    await run(Fiber.joinAll(fibers));
    expect(await run(capture.status())).toBe("ready");
  });

  it("fails with UnavailableError and reports offline when Chromium cannot launch, then recovers", async () => {
    const gate = gatedRenderer();
    const attempts: number[] = [];
    const launch = async (): Promise<PageRenderer> => {
      attempts.push(1);
      if (attempts.length === 1) throw new Error("chromium missing");
      return gate.renderer;
    };
    const capture = await run(makeCaptureService({ launch }));
    const error = await run(Effect.flip(capture.renderMarkCrop(mark, await board())));
    expect(error).toMatchObject({ _tag: "UnavailableError", message: "chromium capture is offline" });
    expect(await run(capture.status())).toBe("offline");

    const fiber = Effect.runFork(capture.renderMarkCrop(mark, await board([card()])));
    await gate.started(1);
    gate.release();
    expect(decode(await run(Fiber.join(fiber)))).toBe("png:148x88");
    expect(await run(capture.status())).toBe("ready");
  });

  it("starts a new browser for the next capture after Chromium exits", async () => {
    const exits: Array<() => void> = [];
    const capture = await run(
      makeCaptureService({
        launch: async (onExit) => {
          const id = exits.push(onExit);
          return { render: async () => bytes(`browser-${id}`) };
        },
      }),
    );
    const shot = async () => decode(await run(capture.renderCard(card(), "night")));
    expect([await shot(), await shot()]).toEqual(["browser-1", "browser-1"]);
    exits[0]?.();
    expect([await shot(), await shot()]).toEqual(["browser-2", "browser-2"]);
  });

  it("maps a renderer crash to UnavailableError", async () => {
    const capture = await run(
      makeCaptureService({ launch: async () => ({ render: () => Promise.reject(new Error("page crashed")) }) }),
    );
    expect(await run(Effect.flip(capture.renderCard(card(), "night")))).toMatchObject({
      _tag: "UnavailableError",
      message: "chromium capture failed",
    });
    expect(await run(capture.status())).toBe("ready");
  });

  it("injects palette tokens, Sideshow kit, and #arrow defs into HTML cards and renders rich cards", async () => {
    const light = await cardMarkup(card(), "light");
    expect(light).toContain('<head><style id="desk-palette">:root{');
    expect(light).toContain("--desk-ground:var(--ground-light)");
    expect(light).toContain('<style id="desk-kit">');
    expect(light).not.toContain('id="desk-kits"');
    expect(light).not.toContain("<script>");
    expect(light).toContain('id="arrow"');
    const issuesOnly = await cardMarkup(card({ kits: ["issues"] }), "black");
    expect(issuesOnly).toContain('<style id="desk-kits">');
    expect(issuesOnly).not.toContain("<script>");
    const peach = await cardMarkup(card({ kits: ["issues", "slides"] }), "peach");
    expect(peach).toContain("--desk-ground:var(--ground-peach)");
    expect(peach).toContain("--color-background-primary:var(--ground-peach)");
    expect(peach).toContain('<style id="desk-kits">');
    expect(peach).toContain("Previous slide");
    expect(markOverlaySvg(mark, "peach", cropBoxOf(mark.target))).toContain('stroke="#d62839"');
    expect(markOverlaySvg(mark, "black", cropBoxOf(mark.target))).toContain('stroke="#f43f5e"');
    expect(
      await cardMarkup(card({ content: '<html><head></head><body class="x"><main>hi</main></body></html>' }), "night"),
    ).toContain('<body class="x"><svg');
    expect(await cardMarkup(card({ content: "<head><title>x</title></head>" }), "night")).toContain(
      '<style id="desk-kit">',
    );
    expect(await cardMarkup(card({ content: "<main>bare</main>" }), "night")).toMatch(
      /^<style id="desk-palette">.*<\/style><style>.*<\/style><style id="desk-kit">.*<\/style><svg .*<\/svg><main>bare<\/main>$/s,
    );
    const md = await cardMarkup(card({ kind: "md", content: "# <script>x</script> & 'q'" }), "black");
    expect(md).toContain('<article class="desk-md"><h1');
    expect(md).toContain('<style id="desk-rich">');
    expect(md).not.toContain("<script>x");
    expect(md).not.toContain("<script>");
    expect(md).not.toContain('id="desk-kit"');
    expect(md).not.toContain("desk-trace");
    const steps = [{ kind: "tool", title: "Bash <ls>", status: "ok" }];
    const trace = await cardMarkup(
      card({ kind: "trace", content: JSON.stringify({ steps, assetUrl: "/a/t.json" }) }),
      "black",
    );
    expect(trace).toMatch(
      /^<!doctype html><html><head><meta charset="utf-8"><style id="desk-palette">.*<\/style><style>.*<\/style><link .*><style id="desk-trace">.*<\/style><\/head><body><section class="desk-trace">.*<\/section><\/body><\/html>$/s,
    );
    expect(trace).toContain(TRACE_CARD_CSS);
    expect(trace).toContain('<span class="desk-trace__label">Bash &lt;ls&gt;</span>');
    expect(trace).toContain('href="/a/t.json"');
    expect(trace).not.toContain("<pre");
  });

  it("sends saved props to HTML cards that declare controls", async () => {
    const props = '<script type="application/json" id="draugh-props">{"controls":[]}</script>';
    expect(await cardMarkup(card({ content: props }), "night")).toContain('new CustomEvent("draugh:props"');
    expect(await cardMarkup(card(), "night")).not.toContain("draugh:props");
  });

  it("composites crimson strokes and shapes over the target card in crop space", async () => {
    const box = cropBoxOf(mark.target);
    expect(box).toEqual({ cardId: "welcome", x: 126, y: 226, w: 148, h: 88 });
    expect(cropBoxOf({ cardId: null, x: 0, y: 0, w: 0, h: 0 })).toMatchObject({ w: 49, h: 49 });

    const svg = markOverlaySvg(mark, "light", box);
    expect(svg).toContain('viewBox="126 226 148 88"');
    expect(svg).toContain('stroke="#d62839"');
    expect(svg).toContain('<path d="M150 250 L200 260" fill="none" stroke-width="4"/>');
    expect(svg).toContain('<rect x="150" y="250" width="100" height="40" fill="#d62839"/>');
    expect(svg).toContain('<ellipse cx="200" cy="270" rx="50" ry="20" fill="none"/>');
    expect(svg).toContain('<line x1="150" y1="250" x2="160" y2="250"/>');
    expect(svg).toContain('marker-end="url(#desk-arrow)"');

    const { html: crop } = await markCropJob(mark, await board([card()]));
    expect(crop).toContain('style="left:-26px;top:-26px;width:320.5px;height:240px"');
    expect(crop).toContain('sandbox="allow-scripts" srcdoc="&lt;!doctype html&gt;');
    expect(crop).toContain('stroke="#f43f5e"');
    expect((await markCropJob(mark, await board())).html).not.toContain("<iframe");
  });

  it("blocks external, private-IP, metadata, and file URLs while allowing local Draugh origins and inline data", async () => {
    const allowed = new Set(["http://127.0.0.1:4242", "http://127.0.0.1:4243"]);
    for (const ok of [
      "about:blank",
      "about:srcdoc",
      "data:image/png;base64,AA==",
      "blob:null/123",
      "http://127.0.0.1:4242/a/shot.png",
      "http://127.0.0.1:4243/s/hero",
    ]) {
      expect(isAllowedCaptureUrl(ok, allowed)).toBe(true);
    }
    for (const blocked of [
      "http://169.254.169.254/latest/meta-data/",
      "https://evil.example/exfil.png",
      "http://127.0.0.1:6379/",
      "http://localhost:4242/a/shot.png",
      "file:///etc/passwd",
      "about:settings",
      "ftp://127.0.0.1:4242/x",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(isAllowedCaptureUrl(blocked, allowed)).toBe(false);
    }
    expect(isAllowedCaptureUrl("https://127.0.0.1:4242/a/x", new Set(["https://127.0.0.1:4242"]))).toBe(true);

    const patterns: string[] = [];
    const actions: Array<readonly [string, string]> = [];
    let handler: ((route: CaptureRoute) => Promise<void>) | null = null;
    await installCaptureRouteGuard(
      {
        route: async (pattern, fn) => {
          patterns.push(pattern);
          handler = fn;
        },
      },
      allowed,
    );
    expect(patterns).toEqual(["**/*"]);
    const fire = async (url: string): Promise<void> => {
      await handler?.({
        request: () => ({ url: () => url, resourceType: () => "image" }),
        fulfill: async () => void actions.push(["fulfill", url]),
        continue: async () => void actions.push(["continue", url]),
        abort: async (code) => void actions.push([`abort:${code ?? ""}`, url]),
      });
    };
    await fire("data:image/png;base64,AA==");
    await fire("http://127.0.0.1:4242/a/ok.png");
    await fire("http://169.254.169.254/latest/meta-data/");
    await fire("https://evil.example/tracker.gif");
    expect(actions).toEqual([
      ["continue", "data:image/png;base64,AA=="],
      ["abort:blockedbyclient", "http://127.0.0.1:4242/a/ok.png"],
      ["abort:blockedbyclient", "http://169.254.169.254/latest/meta-data/"],
      ["abort:blockedbyclient", "https://evil.example/tracker.gif"],
    ]);
  });

  it("downloads each Google font once and lets the page load it, but nothing else on those hosts", async () => {
    const requested: string[] = [];
    let online = false;
    const fonts = createCardFonts(async (url) => {
      requested.push(url);
      return online
        ? new Response("woff", { headers: { "content-type": "font/woff2" } })
        : new Response("", { status: 503 });
    });
    const guards: Array<(route: CaptureRoute) => Promise<void>> = [];
    await installCaptureRouteGuard(
      { route: async (_pattern, handler) => void guards.push(handler) },
      new Set(),
      undefined,
      fonts,
    );
    const load = async (url: string, resourceType = "font") => {
      const outcome: unknown[] = [];
      await guards[0]?.({
        request: () => ({ url: () => url, resourceType: () => resourceType }),
        fulfill: async ({ body, ...rest }) => void outcome.push(body.toString(), rest),
        continue: async () => void outcome.push("continue"),
        abort: async () => void outcome.push("abort"),
      });
      return outcome;
    };
    const font = "https://fonts.gstatic.com/s/inter/v21/a.woff2";
    const sent = ["woff", { contentType: "font/woff2", headers: { "access-control-allow-origin": "*" } }];
    expect(await load(font)).toEqual(["abort"]);
    online = true;
    expect(await load(font)).toEqual(sent);
    expect(await load(font)).toEqual(sent);
    const sheet = "https://fonts.googleapis.com/css2?family=Inter";
    expect(await load(sheet, "stylesheet")).toEqual(sent);
    expect(requested).toEqual([font, font, sheet]);
    expect(await load(sheet)).toEqual(["abort"]);
    expect(await load(font, "stylesheet")).toEqual(["abort"]);
    expect(await load(font, "image")).toEqual(["abort"]);
    for (const url of [
      "http://fonts.gstatic.com/s/a.woff2",
      "https://fonts.gstatic.com/other",
      "https://fonts.gstatic.com.evil.example/s/a.woff2",
      "https://evil.example/?https://fonts.gstatic.com/s/a.woff2",
    ])
      expect(await load(url)).toEqual(["abort"]);
    expect(await load("https://evil.example/?https://fonts.googleapis.com/css2?family=Inter", "stylesheet")).toEqual([
      "abort",
    ]);
    expect(requested).toHaveLength(3);
  });

  it("serves fonts from both Google Fonts URLs, and none when the download breaks or is too big", async () => {
    const fonts = createCardFonts(async (url) => {
      if (url.endsWith("broken")) throw new Error("offline");
      if (url.endsWith("empty")) return new Response(null);
      return new Response(new Uint8Array(url.endsWith("huge") ? 1_000_001 : url.endsWith("large") ? 1_000_000 : 1));
    });
    const font = { body: Buffer.from([0]), contentType: "", headers: { "access-control-allow-origin": "*" } };
    expect(await fonts("https://fonts.googleapis.com/css?family=Inter", "stylesheet")).toEqual(font);
    expect(await fonts("https://fonts.googleapis.com/css2?family=Inter", "stylesheet")).toEqual(font);
    expect(await fonts("https://fonts.gstatic.com/s/empty", "font")).toEqual({ ...font, body: Buffer.alloc(0) });
    expect((await fonts("https://fonts.gstatic.com/s/large", "font"))?.body).toHaveLength(1_000_000);
    expect(await fonts("https://fonts.gstatic.com/s/huge", "font")).toBeUndefined();
    expect(await fonts("https://fonts.gstatic.com/s/broken", "font")).toBeUndefined();
  });

  it("keeps 100 fonts and starts over when another one arrives", async () => {
    const requested: string[] = [];
    const fonts = createCardFonts(async (url) => (requested.push(url), new Response("woff")));
    const load = async (count: number) => {
      for (let i = 0; i < count; i++) await fonts(`https://fonts.gstatic.com/s/${i}.woff2`, "font");
    };
    await load(100);
    await load(100);
    expect(requested).toHaveLength(100);
    await load(101);
    expect(requested).toHaveLength(101);
    await load(1);
    expect(requested).toHaveLength(102);
  });

  it("downloads six fonts at a time and at most 40 for one render", async () => {
    let active = 0;
    let most = 0;
    const requested: string[] = [];
    const fonts = createCardFonts(async (url) => {
      requested.push(url);
      most = Math.max(most, ++active);
      await new Promise((done) => setTimeout(done, 1));
      active -= 1;
      return new Response("woff");
    });
    let load = async (_url: string, _type: string): Promise<void> => undefined;
    const browser: CaptureBrowser = {
      newContext: async () => ({
        newPage: async () => ({
          route: async (_pattern, handler) => {
            load = (url, type) =>
              handler({
                request: () => ({ url: () => url, resourceType: () => type }),
                fulfill: async () => undefined,
                continue: async () => undefined,
                abort: async () => undefined,
              });
          },
          setViewportSize: async () => undefined,
          goto: async () => undefined,
          setContent: async (html) => {
            await Promise.all(
              Array.from({ length: 60 }, async (_, i) => {
                await load(`https://fonts.gstatic.com/s/${html}-${i}.png`, "image");
                await load(`https://fonts.gstatic.com/s/${html}-${i}.woff2`, "font");
              }),
            );
          },
          screenshot: async () => bytes("shot"),
        }),
        clearCookies: async () => undefined,
        close: async () => undefined,
      }),
      once: () => undefined,
    };
    const renderer = createPooledPageRenderer(browser, new Set(), undefined, fonts);
    await renderer.render({ html: "a", width: 10, height: 10 });
    expect([most, requested.length]).toEqual([6, 40]);
    await renderer.render({ html: "b", width: 10, height: 10 });
    expect(requested).toHaveLength(80);
  });

  it("closes a page after 100 pictures, so the requests Playwright keeps for it are freed, and closes extra pages", async () => {
    let opened = 0;
    const closed: number[] = [];
    const browser: CaptureBrowser = {
      newContext: async () => {
        const id = ++opened;
        return {
          newPage: async () => ({
            route: async () => undefined,
            setViewportSize: async () => undefined,
            goto: async () => undefined,
            setContent: async () => undefined,
            screenshot: async () => bytes("shot"),
          }),
          clearCookies: async () => undefined,
          close: async () => void closed.push(id),
        };
      },
      once: () => undefined,
    };
    const renderer = createPooledPageRenderer(browser, new Set());
    const renderMany = async (count: number) => {
      for (let i = 0; i < count; i++) await renderer.render({ html: "", width: 1, height: 1 });
    };
    await renderMany(99);
    expect([opened, closed]).toEqual([1, []]);
    await renderMany(1);
    expect([opened, closed]).toEqual([1, [1]]);
    await renderMany(100);
    expect([opened, closed]).toEqual([2, [1, 2]]);

    await Promise.all([renderMany(1), renderMany(1), renderMany(1), renderMany(1)]);
    expect([opened, closed]).toEqual([6, [1, 2]]);
    await renderMany(1);
    expect([opened, closed.length]).toEqual([6, 3]);
  });

  it("installs the SSRF route guard on every pooled page and recycles, resizes, and cleans up contexts", async () => {
    const allowed = new Set(["http://127.0.0.1:4242"]);
    const events: string[] = [];
    let failNextSetContent = false;
    let failNextReset = false;
    let contextSeq = 0;

    const barriers: Array<() => void> = [];
    let resolveThree = (): void => undefined;
    const threeWaiting = new Promise<void>((done) => {
      resolveThree = done;
    });
    let holdOnSetContent = false;

    const browser: CaptureBrowser = {
      newContext: async ({ viewport, deviceScaleFactor, ...isolation }) => {
        expect(isolation).toEqual({ offline: true, serviceWorkers: "block", acceptDownloads: false });
        const id = ++contextSeq;
        events.push(`newContext:${id}:${viewport.width}x${viewport.height}@${deviceScaleFactor}`);
        return {
          newPage: async () => ({
            route: async (pattern, handler) => {
              events.push(`route:${id}:${pattern}`);
              await handler({
                request: () => ({ url: () => "http://169.254.169.254/", resourceType: () => "image" }),
                fulfill: async () => void events.push(`fulfill:${id}`),
                continue: async () => void events.push(`continue:${id}`),
                abort: async (code) => void events.push(`abort:${id}:${code}`),
              });
            },
            setViewportSize: async ({ width, height }) => void events.push(`resize:${id}:${width}x${height}`),
            goto: async (url) => {
              if (failNextReset) {
                failNextReset = false;
                throw new Error("reset failed");
              }
              events.push(`goto:${id}:${url}`);
            },
            setContent: async (_html, { waitUntil }) => {
              if (failNextSetContent) {
                failNextSetContent = false;
                throw new Error("render boom");
              }
              events.push(`setContent:${id}:${waitUntil}`);
              if (holdOnSetContent) {
                await new Promise<void>((done) => {
                  barriers.push(done);
                  if (barriers.length === 3) resolveThree();
                });
              }
            },
            screenshot: async ({ type }) => {
              events.push(`screenshot:${id}:${type}`);
              return bytes(`shot-${id}`);
            },
          }),
          clearCookies: async () => void events.push(`clearCookies:${id}`),
          close: async () => void events.push(`close:${id}`),
        };
      },
      once: (event, listener) => {
        events.push(event);
        listener();
      },
    };

    const renderer = createPooledPageRenderer(browser, allowed);
    expect(decode(await renderer.render({ html: "<p>1</p>", width: 100, height: 80 }))).toBe("shot-1");
    expect(decode(await renderer.render({ html: "<p>2</p>", width: 100, height: 80 }))).toBe("shot-1");
    expect(decode(await renderer.render({ html: "<p>3</p>", width: 200, height: 90 }))).toBe("shot-1");
    expect(events).toContain("route:1:**/*");
    expect(events).toContain("abort:1:blockedbyclient");
    expect(events).toContain("resize:1:200x90");
    expect(events).toContain("goto:1:about:blank");
    expect(events).toContain("clearCookies:1");

    failNextSetContent = true;
    await expect(renderer.render({ html: "<p>bad</p>", width: 200, height: 90 })).rejects.toThrow("render boom");
    expect(events).toContain("close:1");

    failNextReset = true;
    expect(decode(await renderer.render({ html: "<p>4</p>", width: 120, height: 60 }))).toBe("shot-2");
    expect(events).toContain("close:2");

    holdOnSetContent = true;
    const p1 = renderer.render({ html: "<p>a</p>", width: 50, height: 50 });
    const p2 = renderer.render({ html: "<p>b</p>", width: 50, height: 50 });
    const p3 = renderer.render({ html: "<p>c</p>", width: 50, height: 50 });
    await threeWaiting;
    barriers[0]!();
    barriers[1]!();
    await Promise.all([p1, p2]);
    barriers[2]!();
    await p3;
    expect(events.filter((e) => e.startsWith("close:")).length).toBe(3);

    let launchOpts: { readonly headless: boolean } | null = null;
    holdOnSetContent = false;
    const onExit = () => void events.push("exit");
    const launched = await launchPlaywright(allowed, onExit, async () => ({
      chromium: {
        launch: async (opts) => {
          launchOpts = opts;
          return browser;
        },
      },
    }));
    expect(events.slice(-2)).toEqual(["disconnected", "exit"]);
    expect(launchOpts).toEqual({ headless: true });
    expect(decode(await launched.render({ html: "<p>via-launch</p>", width: 64, height: 64 }))).toMatch(/^shot-/);
  });
});

describe("adapters/chromium captureXPost", () => {
  const tweet = Schema.decodeSync(TweetId)("2087881946475216931");
  const url = "https://x.com/infinterenders/status/2087881946475216931";
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const temp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "desk-xcap-"));
    dirs.push(dir);
    return dir;
  };
  const shot: XShot = { png: bytes("png-2x"), width: 598, height: 860 };

  it("saves the shot as /a/x-<id>.png in the assets dir and passes the profile, url, and palette", async () => {
    const profile = temp();
    const assets = join(temp(), "assets");
    const calls: Array<ReadonlyArray<string>> = [];
    const service = await run(
      makeCaptureService({
        xProfileDir: profile,
        assetsDir: assets,
        shootX: async (dir, target, palette) => {
          calls.push([dir, target, palette]);
          return shot;
        },
      }),
    );
    expect(await run(service.captureXPost(tweet, url, "peach"))).toEqual({
      url: `/a/x-${tweet}.png`,
      width: 598,
      height: 860,
    });
    expect(calls).toEqual([[profile, url, "peach"]]);
    expect(decode(readFileSync(join(assets, `x-${tweet}.png`)))).toBe("png-2x");
  });

  it("returns null without a profile, assets dir, or existing profile, and when the shot fails", async () => {
    const shootX = async (): Promise<XShot> => shot;
    const assets = temp();
    const none = await run(makeCaptureService({ xProfileDir: null, assetsDir: assets, shootX }));
    expect(await run(none.captureXPost(tweet, url, "night"))).toBeNull();
    const noAssets = await run(makeCaptureService({ xProfileDir: temp(), shootX }));
    expect(await run(noAssets.captureXPost(tweet, url, "night"))).toBeNull();
    const missing = await run(makeCaptureService({ xProfileDir: join(assets, "nope"), assetsDir: assets, shootX }));
    expect(await run(missing.captureXPost(tweet, url, "night"))).toBeNull();
    const failing = await run(
      makeCaptureService({
        xProfileDir: temp(),
        assetsDir: assets,
        shootX: async () => {
          throw new Error("signed out");
        },
      }),
    );
    expect(await run(failing.captureXPost(tweet, url, "night"))).toBeNull();
    expect(await run(makeCaptureService().pipe(Effect.flatMap((s) => s.captureXPost(tweet, url, "night"))))).toBeNull();
  });

  it("copies only the sign-in files of the profile into a fresh temp dir", () => {
    const profile = temp();
    mkdirSync(join(profile, "Default", "Local Storage"), { recursive: true });
    writeFileSync(join(profile, "Local State"), "state");
    writeFileSync(join(profile, "Default", "Cookies"), "cookies");
    writeFileSync(join(profile, "Default", "Local Storage", "leveldb"), "ls");
    writeFileSync(join(profile, "Default", "History"), "private");
    writeFileSync(join(profile, "SingletonLock"), "lock");
    const copy = copyXProfile(profile);
    try {
      expect(copy).not.toBe(profile);
      expect(readFileSync(join(copy, "Local State"), "utf8")).toBe("state");
      expect(readFileSync(join(copy, "Default", "Cookies"), "utf8")).toBe("cookies");
      expect(readFileSync(join(copy, "Default", "Local Storage", "leveldb"), "utf8")).toBe("ls");
      expect(existsSync(join(copy, "Default", "History"))).toBe(false);
      expect(existsSync(join(copy, "SingletonLock"))).toBe(false);
      expect(existsSync(join(copy, "Default", "IndexedDB"))).toBe(false);
      expect(X_PROFILE_FILES).toContain("Default/Cookies-journal");
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
