// why: launching and rendering are awaits, so each ends in its own step. Not checked: page reuse, the two-permit pool and X.com shots.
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

/** @leadsTo worksAgain */
export const captureFailed = () => lastCapture === "failed";
