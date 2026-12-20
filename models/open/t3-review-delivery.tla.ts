/**
 * Models the T3 relay handing one human review to a thread: `dispatch`, `deliver`, `reconcile` and `recover` in
 * `scripts/t3-routes.mjs`, and the loop in `scripts/t3-relay.mjs`. Each SQLite statement is one step. A `t3 thread send`
 * lands and returns separately, because the CLI can fail or the relay can stop on either side of the landing.
 *
 * `recover` waits 45 seconds so that an interrupted send has landed or never will. The model takes that as given.
 * Left out: two relays, several reviews, route changes (`t3-board-routes.tla.ts`), archived and snoozed threads.
 */
type Receipt = "none" | "checking" | "blocked" | "accepted" | "read";

/** The thread already holds 100 messages, so `thread show --messages 100` always returns a full page. */
let threadIsLong: boolean;
let receipt: Receipt = "none";
let send: "idle" | "started" | "landed" = "idle";
let messagesSent = 0;
let messageInLatestPage = false;
let failures = 0;
let cursorPassedReview = false;

/** @fair */
export const claimAndStartSend = () => {
  if (send !== "idle" || (receipt !== "none" && receipt !== "blocked")) return;
  receipt = "checking";
  send = "started";
};

/** @fair */
export const sendLands = () => {
  if (send !== "started") return;
  send = "landed";
  messagesSent += 1;
  messageInLatestPage = true;
};

/** @fair */
export const sendReturns = () => {
  if (send !== "landed") return;
  send = "idle";
  if (receipt === "checking") receipt = "accepted";
};

/** The CLI exits with an error or times out, or the relay restarts. The receipt stays at `checking`. */
export const sendIsInterrupted = () => {
  if (send === "idle" || failures === 2) return;
  send = "idle";
  failures += 1;
};

/** @fair */
export const recover = () => {
  if (send !== "idle" || receipt !== "checking") return;
  if (messageInLatestPage) receipt = "accepted";
  else if (!threadIsLong) receipt = "blocked";
};

/** Another 100 messages arrive, which also push this review's notification off the latest page. */
export const threadGrows = () => {
  if (threadIsLong && !messageInLatestPage) return;
  threadIsLong = true;
  messageInLatestPage = false;
};

export const agentReads = () => {
  if (messagesSent === 0) return;
  receipt = "read";
};

/** @fair */
export const checkpoint = () => {
  if (receipt !== "accepted" && receipt !== "read") return;
  cursorPassedReview = true;
};

export const reviewIsSentOnce = () => messagesSent <= 1;

export const cursorNeverSkipsAnUnsentReview = () => !cursorPassedReview || messagesSent > 0;

/**
 * An interrupted send may delay a review but can't stop the Board's later reviews forever.
 * @eventually
 */
export const relayMovesPastTheReview = () => cursorPassedReview;
