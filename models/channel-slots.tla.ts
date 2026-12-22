// why: polls need no slot and also run on a timer, so reviews arrive even when no slot is free. `CAP` is below the number of Boards. Not checked: dropped links and Board changes.
type Board = "main" | "plan" | "design";

const CAP = 2;

let channelHolds = 0;
let webHolds = 0;
let submitted: Record<Board, boolean> = { main: false, plan: false, design: false };
let heard: Record<Board, boolean> = { main: false, plan: false, design: false };

export const openSignals = () => {
  if (channelHolds === 1 || channelHolds + webHolds >= CAP) return;
  channelHolds += 1;
};

export const webOpens = () => {
  if (channelHolds + webHolds >= CAP) return;
  webHolds += 1;
};

export const webCloses = () => {
  if (webHolds === 0) return;
  webHolds -= 1;
};

export const submit = (board: Board) => {
  submitted[board] = true;
};

/** @fair */
export const poll = (board: Board) => {
  if (!submitted[board]) return;
  heard[board] = true;
};

export const channelLeavesRoomForOthers = () => channelHolds < CAP;

const everyReviewIsHeard = () =>
  heard.main === submitted.main && heard.plan === submitted.plan && heard.design === submitted.design;

/** @leadsTo everyReviewIsHeard */
export const someReviewWaits = () => !everyReviewIsHeard();
