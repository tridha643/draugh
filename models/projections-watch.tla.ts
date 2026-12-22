// why: `publish` reads the Card and then writes it with `If-Match`, so the human can save in between. Not checked: the comparison, generations, cancelled jobs, a second watcher and a Board that is down.
let version = 0;
let cardValues = 0;
let appliedValues = 0;
let cardIsStale = false;
let watcher: "waiting" | "refreshing" | "marking stale" | "exited" = "waiting";
let read: { version: number; values: number } | null = null;
let runnerFailures = 0;

export const humanApplies = () => {
  if (appliedValues === 3) return;
  appliedValues += 1;
  cardValues = appliedValues;
  version += 1;
};

/** @fair */
export const startRefresh = () => {
  if (watcher !== "waiting") return;
  watcher = "refreshing";
};

export const comparisonFails = () => {
  if (watcher !== "refreshing" || read !== null || runnerFailures === 2) return;
  runnerFailures += 1;
  watcher = "marking stale";
};

/** @fair */
export const readCard = () => {
  if ((watcher !== "refreshing" && watcher !== "marking stale") || read !== null) return;
  read = { version, values: cardValues };
};

/** @fair */
export const writeCard = () => {
  if (read === null) return;
  const before = read;
  read = null;
  const stale = watcher === "marking stale";
  if (before.version !== version) {
    watcher = stale ? "waiting" : "marking stale";
    return;
  }
  watcher = "waiting";
  if (cardIsStale === stale) return;
  cardValues = before.values;
  cardIsStale = stale;
  version += 1;
};

export const watcherKeepsRunning = () => watcher !== "exited";

export const appliedValuesAreKept = () => cardValues === appliedValues;

/** @alwaysEventually */
export const cardBecomesFreshAgain = () => !cardIsStale;
