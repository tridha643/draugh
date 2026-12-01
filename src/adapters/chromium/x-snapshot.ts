import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Palette } from "../../domain/board.ts";

/** Only the sign-in state; caches, history, and the `SingletonLock` of the live profile stay behind. */
export const X_PROFILE_FILES = [
  "Local State",
  "Default/Cookies",
  "Default/Cookies-journal",
  "Default/Preferences",
  "Default/Local Storage",
  "Default/IndexedDB",
] as const;

/** CSS-px viewport; the shot is taken at 2x DPR. */
const X_VIEWPORT = { width: 600, height: 960 } as const;
const MAX_SHOT_HEIGHT = 860;
const TWEET_TIMEOUT_MS = 12_000;
const NAV_TIMEOUT_MS = 15_000;
const SETTLE_MS = 600;
const DARK_PALETTES: ReadonlySet<Palette> = new Set(["night", "black"]);

export interface XShot {
  readonly png: Uint8Array;
  /** CSS px of the captured tweet; the PNG is twice this size. */
  readonly width: number;
  readonly height: number;
}

/** Copies the sign-in files of a Chromium profile into a fresh temp dir; the live profile is only read. */
export const copyXProfile = (profileDir: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-x-profile-"));
  for (const rel of X_PROFILE_FILES) {
    const from = join(profileDir, rel);
    if (existsSync(from)) cpSync(from, join(dir, rel), { recursive: true });
  }
  return dir;
};

/** Off-screen headed Chromium (X blocks headless) on a throwaway copy of the signed-in profile. */
export const shootXPost = async (profileDir: string, url: string, palette: Palette): Promise<XShot> => {
  const { chromium } = await import("playwright");
  const dir = copyXProfile(profileDir);
  try {
    const context = await chromium.launchPersistentContext(dir, {
      headless: false,
      viewport: X_VIEWPORT,
      deviceScaleFactor: 2,
      colorScheme: DARK_PALETTES.has(palette) ? "dark" : "light",
      args: ["--disable-blink-features=AutomationControlled", "--window-position=-32000,-32000"],
    });
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
      const tweet = page.locator('article[data-testid="tweet"]').first();
      await tweet.waitFor({ timeout: TWEET_TIMEOUT_MS });
      // Every sticky / fixed layer outside the tweet (top bar, "See new posts", bottom bar, scrims) would
      // otherwise overlap the crop.
      await tweet.evaluate((article) => {
        for (const el of document.querySelectorAll<HTMLElement>("body *")) {
          const { position } = getComputedStyle(el);
          if ((position === "sticky" || position === "fixed") && !el.contains(article)) {
            el.style.setProperty("display", "none", "important");
          }
        }
        article.scrollIntoView({ block: "start" });
      });
      await page.waitForTimeout(SETTLE_MS);
      const box = await tweet.boundingBox();
      if (box === null) throw new Error("tweet has no layout box");
      const clip = { x: box.x, y: Math.max(0, box.y), width: box.width, height: Math.min(box.height, MAX_SHOT_HEIGHT) };
      const png = new Uint8Array(await page.screenshot({ type: "png", clip }));
      return { png, width: Math.round(clip.width), height: Math.round(clip.height) };
    } finally {
      await context.close().catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
