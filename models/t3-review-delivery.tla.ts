// why: the CLI can fail or the relay can stop on either side of a send's landing, so landing and returning are two steps. The model assumes that an interrupted send lands within the relay's 45-second wait or never. Not checked: two relays, several reviews, route changes, and archived and snoozed threads.
type Receipt = "none" | "checking" | "blocked" | "accepted" | "read";
type Pages = 0 | 1 | 2;

let threadPages: 1 | 2 = 1;
let pagesRead: Pages = 0;
let notificationPageFromNewest: Pages = 0;
let receipt: Receipt = "none";
let send: "idle" | "started" | "landed" = "idle";
let messagesSent = 0;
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
  notificationPageFromNewest = 1;
};

/** @fair */
export const sendReturns = () => {
  if (send !== "landed") return;
  send = "idle";
  if (receipt === "checking") receipt = "accepted";
};

export const sendIsInterrupted = () => {
  if (send === "idle" || failures === 2) return;
  send = "idle";
  failures += 1;
};

/** @fair */
export const recover = () => {
  if (send !== "idle" || receipt !== "checking") return;
  pagesRead = pagesRead === 0 ? 1 : 2;
  if (notificationPageFromNewest !== 0 && notificationPageFromNewest <= pagesRead) receipt = "accepted";
  else if (threadPages <= pagesRead) receipt = "blocked";
  else return;
  pagesRead = 0;
};

export const threadGrows = () => {
  if (threadPages === 2) return;
  threadPages = 2;
  if (notificationPageFromNewest === 1) notificationPageFromNewest = 2;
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

/** @eventually */
export const relayMovesPastTheReview = () => cursorPassedReview;
