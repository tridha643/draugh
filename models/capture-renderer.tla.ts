/**
 * Models `makeCaptureService` in `src/adapters/chromium/capture.ts`: the first capture launches Chromium, later ones
 * share that promise, and a failed launch or a disconnected browser clears it. Launching and rendering are awaits, so
 * each ends in its own step. Chromium can crash or be killed at any time after it starts.
 *
 * Left out: page reuse, the two-permit pool, and X.com shots, which start their own browser.
 */
type Renderer = "none" | "launching" | "memoized";

let renderer: Renderer = "none";
let chromiumAlive = false;
let launches = 0;
let lastCapture: "none" | "png" | "failed" = "none";
let crashes = 0;

/** @fair */
export const startLaunch = () => {
  if (renderer !== "none") return;
  renderer = "launching";
  launches += 1;
};

/** @strongFair */
export const launchSucceeds = () => {
  if (renderer !== "launching") return;
  renderer = "memoized";
  chromiumAlive = true;
  launches -= 1;
};

export const launchFails = () => {
  if (renderer !== "launching") return;
  renderer = "none";
  lastCapture = "failed";
  launches -= 1;
};

/** @fair */
export const capture = () => {
  if (renderer !== "memoized") return;
  lastCapture = chromiumAlive ? "png" : "failed";
};

export const crash = () => {
  if (!chromiumAlive || crashes === 1) return;
  chromiumAlive = false;
  renderer = "none";
  crashes += 1;
};

export const launchesOneBrowserAtATime = () => launches <= 1;

const worksAgain = () => lastCapture === "png";

/**
 * A failed capture answers `503` with `Retry-After`, so retrying has to work sooner or later.
 * @leadsTo worksAgain
 */
export const captureFailed = () => lastCapture === "failed";
