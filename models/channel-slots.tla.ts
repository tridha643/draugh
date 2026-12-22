/**
 * Models `followReviews` in `src/adapters/mcp/channel.ts` while other clients share the `MAX_HOLD_CONNECTIONS` slots in
 * `src/adapters/http/held-connections.ts`. The channel holds one stream that announces reviews on any board, and reads
 * each board's reviews with short `events/poll` requests that need no slot. It also polls on a timer, so an older
 * server that announces nothing, or one with no free slot, still delivers.
 *
 * Left out: dropped links and board changes (see `channel-recreate.tla.ts`).
 */
type Board = "main" | "plan" | "design";

/** `MAX_HOLD_CONNECTIONS`, scaled down below the number of boards. */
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
