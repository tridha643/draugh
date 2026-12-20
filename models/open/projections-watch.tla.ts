/**
 * Models `draugh projections --watch` refreshing one Card while a human applies new control values: `projections`,
 * `run` and `markStale` in `scripts/projections-runner.mjs`, and `publish` in `scripts/projections-card.mjs`. `publish`
 * reads the Card, then writes it with `If-Match`, so it is two steps and the human can save in between. The human's
 * Apply (`applyCardProps` in `web/src/engine/deskClient.ts`) is also a guarded write, so it is one step here.
 *
 * Left out: the comparison itself, generations and cancelled jobs, a second watcher, and a Board that is down.
 */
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

/** The repository changes mid-comparison, extraction fails, or the runner exits. */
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
    // 409. `run`'s error is caught and retried, but `markStale` rethrows everything except network errors and 5xx.
    watcher = stale ? "exited" : "marking stale";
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
