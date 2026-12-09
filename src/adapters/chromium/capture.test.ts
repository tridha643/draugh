import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber, Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  CardId,
  InstanceId,
  MarkId,
  TweetId,
  baseVersionOf,
  type CardRecord,
  type MarkRecord,
} from "../../domain/board.ts";
import type { CaptureServiceShape } from "../../ports/capture.ts";
import {
  cardMarkup,
  cropBoxOf,
  makeCaptureService,
  markCropMarkup,
  markOverlaySvg,
  type PageRenderer,
  type RenderJob,
} from "./capture.ts";
import { TRACE_CARD_CSS } from "../http/trace-card.ts";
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

/** Renderer whose jobs stay pending until `release()`; `started(n)` resolves once n jobs are in flight. */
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
    const error = await run(Effect.flip(capture.renderMarkCrop(mark, null, "black")));
    expect(error).toMatchObject({ _tag: "UnavailableError", message: "chromium capture is offline" });
    expect(await run(capture.status())).toBe("offline");

    const fiber = Effect.runFork(capture.renderMarkCrop(mark, card(), "black"));
    await gate.started(1);
    gate.release();
    expect(decode(await run(Fiber.join(fiber)))).toBe("png:148x88");
    expect(await run(capture.status())).toBe("ready");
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

  it("injects palette tokens, Sideshow kit, and #arrow defs into HTML cards and escapes non-HTML cards", () => {
    const light = cardMarkup(card(), "light");
    expect(light).toContain('<head><style id="desk-palette">:root{');
    expect(light).toContain("--desk-ground:var(--ground-light)");
    expect(light).toContain('<style id="desk-kit">');
    expect(light).not.toContain('id="desk-kits"');
    expect(light).not.toContain("<script>");
    expect(light).toContain('id="arrow"');
    const issuesOnly = cardMarkup(card({ kits: ["issues"] }), "black");
    expect(issuesOnly).toContain('<style id="desk-kits">');
    expect(issuesOnly).not.toContain("<script>");
    const peach = cardMarkup(card({ kits: ["issues", "slides"] }), "peach");
    expect(peach).toContain("--desk-ground:var(--ground-peach)");
    expect(peach).toContain("--color-background-primary:var(--ground-peach)");
    expect(peach).toContain('<style id="desk-kits">');
    expect(peach).toContain("Previous slide");
    expect(markOverlaySvg(mark, "peach", cropBoxOf(mark.target))).toContain('stroke="#d62839"');
    expect(markOverlaySvg(mark, "black", cropBoxOf(mark.target))).toContain('stroke="#f43f5e"');
    expect(
      cardMarkup(card({ content: '<html><head></head><body class="x"><main>hi</main></body></html>' }), "night"),
    ).toContain('<body class="x"><svg');
    expect(cardMarkup(card({ content: "<head><title>x</title></head>" }), "night")).toContain('<style id="desk-kit">');
    expect(cardMarkup(card({ content: "<main>bare</main>" }), "night")).toMatch(
      /^<style id="desk-palette">.*<\/style><style id="desk-kit">.*<\/style><svg .*<\/svg><main>bare<\/main>$/s,
    );
    const md = cardMarkup(card({ kind: "md", content: "# <script>x</script> & 'q'" }), "black");
    expect(md).toContain("# &lt;script&gt;x&lt;/script&gt; &amp; &#39;q&#39;");
    expect(md).not.toContain("<script>");
    expect(md).not.toContain('id="desk-kit"');
    expect(md).not.toContain("desk-trace");
    const steps = [{ kind: "tool", title: "Bash <ls>", status: "ok" }];
    const trace = cardMarkup(
      card({ kind: "trace", content: JSON.stringify({ steps, assetUrl: "/a/t.json" }) }),
      "black",
    );
    expect(trace).toMatch(
      /^<!doctype html><html><head><meta charset="utf-8"><style id="desk-palette">.*<\/style><style id="desk-trace">.*<\/style><\/head><body><section class="desk-trace">.*<\/section><\/body><\/html>$/s,
    );
    expect(trace).toContain(TRACE_CARD_CSS);
    expect(trace).toContain('<span class="desk-trace__label">Bash &lt;ls&gt;</span>');
    expect(trace).toContain('href="/a/t.json"');
    expect(trace).not.toContain("<pre");
  });

  it("composites crimson strokes and shapes over the target card in crop space", () => {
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

    const crop = markCropMarkup(mark, card(), "night");
    expect(crop).toContain('style="left:-26px;top:-26px;width:320.5px;height:240px"');
    expect(crop).toContain('sandbox="allow-scripts" srcdoc="&lt;!doctype html&gt;');
    expect(crop).toContain('stroke="#f43f5e"');
    expect(markCropMarkup(mark, null, "night")).not.toContain("<iframe");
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
