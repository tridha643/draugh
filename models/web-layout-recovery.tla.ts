// why: two moves on one item, one live delivery, one inline event, one concurrent edit, a reload and a clone. Omits storage errors, batches and ordinary outbox retries.
import { acceptsLayout } from "../src/domain/layout-guard.ts";

type Tab = "original" | "clone";
type Resolution = "pending" | "discarded" | "answered" | "observed";
let latest = 0;
let pending = 0;
let base = 0;
let seq = 0;
let saved = 0;
let live = false;
let inline = false;
let remoteSeq = 0;
let switched = false;
let reloaded = false;
let snapshot = 0;
let retries = 0;
let lastAction = { owner: true, loaded: true, pending: true };
let retried = { base: 0, remoteSeq: 0 };
let observedValue = -1;
let answeredBy: Tab | null = null;
let resolution: Record<Tab, Resolution> = { original: "pending", clone: "pending" };

export const move = () => {
  if (reloaded) return;
  if (latest < 2) {
    latest++;
    pending = latest;
  }
};

const deliverFirstMove = () => {
  live = true;
  saved = 1;
  seq++;
};

export const firstMoveAnswered = () => {
  if (reloaded) return;
  if (latest > 0 && !live) {
    deliverFirstMove();
    if (seq === base + 1) base = seq;
    if (pending === 1) pending = 0;
  }
};

export const liveWriteLandsUnanswered = () => {
  if (latest > 0 && !live) deliverFirstMove();
};

export const inlineEventApplied = () => {
  if (!inline) {
    inline = true;
    seq++;
    if (!pending) base = seq;
  }
};

export const anotherEdit = () => {
  if (!remoteSeq) {
    saved = 3;
    seq++;
    remoteSeq = seq;
  }
};

export const reloadAndDuplicate = () => {
  if (!pending) return;
  reloaded = true;
  snapshot = pending;
};

export const changeAccount = () => {
  switched = !switched;
};

const recordAction = (tab: Tab, reason: Resolution) => {
  lastAction = { owner: !switched, loaded: reloaded, pending: resolution[tab] === "pending" };
  resolution = { ...resolution, [tab]: reason };
};

export const discard = (tab: Tab) => {
  if (!reloaded || switched || resolution[tab] !== "pending") return;
  recordAction(tab, "discarded");
};

export const observeBoard = (tab: Tab) => {
  if (!reloaded || switched || resolution[tab] !== "pending") return;
  if (saved !== snapshot) return;
  observedValue = saved;
  recordAction(tab, "observed");
};

export const retry = (tab: Tab, answered: boolean) => {
  if (!reloaded || resolution[tab] !== "pending") return;
  const caller = switched ? "other" : "owner";
  if (!acceptsLayout({ instance: "owner", seq: base }, caller, seq)) return;
  retried = { base, remoteSeq };
  saved = snapshot;
  seq++;
  retries++;
  if (answered) answeredBy = tab;
  recordAction(tab, answered ? "answered" : "pending");
};

export const onlyOwnerActsOnOutstandingRecords = () => lastAction.owner && lastAction.loaded && lastAction.pending;
export const retriesNeverOverwriteConcurrentChanges = () => retried.remoteSeq <= retried.base;
export const duplicatedTabsCannotApplyTwice = () => retries <= 1;
export const olderAnswersKeepNewerChanges = () => latest !== 2 || pending === 2;
export const reloadFreezesPendingWork = () => !reloaded || (snapshot > 0 && snapshot === pending);
export const onlyTheAnsweredTabClearsOnRetry = () =>
  (resolution.original !== "answered" || answeredBy === "original") &&
  (resolution.clone !== "answered" || answeredBy === "clone");
export const onlyMatchingSnapshotsRelease = () => observedValue < 0 || observedValue === snapshot;
export const eachDeliveryAdvancesOnce = () =>
  seq === (live ? 1 : 0) + (remoteSeq ? 1 : 0) + (inline ? 1 : 0) + retries;
export const noUnsentDeliveries = () => !live || latest > 0;
