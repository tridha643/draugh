// why: two edits to one item, one live answer, one reload, one cloned tab, one other account and one remote change. Omits storage failures, multi-item batches and the ordinary outbox.
import { acceptsLayout } from "../src/domain/layout-guard.ts";

type Edit = 0 | 1 | 2;
type Tab = "original" | "clone";
let latest: Edit = 0;
let pending: Edit = 0;
let base = 0;
let seq = 0;
let liveAnswered = false;
let reloaded = false;
let remote = false;
let switched = false;
let retryCount = 0;
let wrongOwner = false;
let overwroteRemote = false;
let released: Record<Tab, boolean> = { original: false, clone: false };
let acknowledged: Record<Tab, boolean> = { original: false, clone: false };
let discarded: Record<Tab, boolean> = { original: false, clone: false };

export const move = () => {
  if (reloaded || latest === 2) return;
  latest = latest === 0 ? 1 : 2;
  pending = latest;
};

export const firstMoveAnswered = () => {
  if (reloaded || latest === 0 || liveAnswered) return;
  liveAnswered = true;
  seq++;
  if (seq === base + 1) base = seq;
  if (pending === 1) pending = 0;
};

export const reloadAndDuplicate = () => {
  if (reloaded || pending === 0) return;
  reloaded = true;
};

export const anotherEdit = () => {
  if (remote || !latest) return;
  remote = true;
  seq++;
};

export const changeAccount = () => {
  switched = !switched;
};

export const discard = (tab: Tab) => {
  if (!reloaded || released[tab] || switched) return;
  discarded = { ...discarded, [tab]: true };
  released = { ...released, [tab]: true };
};

export const retry = (tab: Tab, answered: boolean) => {
  if (!reloaded || released[tab] || retryCount >= 2) return;
  const caller = switched ? "other" : "owner";
  if (!acceptsLayout({ instance: "owner", seq: base }, caller, seq)) return;
  wrongOwner = switched;
  overwroteRemote = remote;
  seq++;
  retryCount++;
  if (!answered) return;
  acknowledged = { ...acknowledged, [tab]: true };
  released = { ...released, [tab]: true };
};

export const onlyTheOwnerCanRetry = () => !wrongOwner;
export const aConcurrentEditSurvives = () => !overwroteRemote;
export const duplicatedTabsCannotApplyTwice = () => retryCount <= 1;
export const olderAnswersKeepNewerChanges = () => latest !== 2 || pending === 2;
export const onlyAcknowledgementOrDiscardClears = () =>
  (!released.original || acknowledged.original || discarded.original) &&
  (!released.clone || acknowledged.clone || discarded.clone);
