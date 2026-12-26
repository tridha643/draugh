// why: `publish` reads the Card and then writes it with `If-Match`, so a person can save in between, by restoring an older revision. An edited Card stops the watcher. Not checked: the comparison, generations, cancelled jobs, a second watcher and a Board that is down.
let version = 0;
let restores = 0;
let hasUnreadSave = false;
let replacedUnreadSave = false;
let cardIsStale = false;
let watcher: "waiting" | "refreshing" | "marking stale" | "exited" = "waiting";
let read: { version: number } | null = null;
let runnerFailures = 0;

export const humanRestoresStaleRevision = () => {
  if (restores === 3) return;
  restores += 1;
  hasUnreadSave = true;
  cardIsStale = true;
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
  read = { version };
  hasUnreadSave = false;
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
  if (hasUnreadSave) replacedUnreadSave = true;
  cardIsStale = stale;
  version += 1;
};

export const watcherKeepsRunning = () => watcher !== "exited";

export const unreadSavesAreKept = () => !replacedUnreadSave;

/** @alwaysEventually */
export const cardBecomesFreshAgain = () => !cardIsStale;
