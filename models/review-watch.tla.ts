/**
 * Models `draugh watch --marks`, which `plugin/scripts/watch-marks.sh` keeps running: `followReviews` in
 * `src/adapters/mcp/channel.ts`. It lists Boards by id, then polls each one. A poll returns the Board's generation, and
 * a new generation restarts the cursor at 0. The Board can be recreated more than once, and between the two requests.
 *
 * Every event here is a review. Left out: several Boards, failed requests (both loops retry them), and a restart of the
 * watch process itself, which starts at the current head.
 */
let boardExists = true;
let generation = 1;
/** Highest event seq on the Board. A recreated Board starts again at 0. */
let head = 0;
let notified = 0;
let following = true;
let cursor = 0;
/** The generation the cursor belongs to; 0 before the first poll. */
let cursorGeneration = 0;

export const humanSubmitsReview = () => {
  if (!boardExists || head === 2) return;
  head += 1;
};

export const humanDeletesBoard = () => {
  if (!boardExists) return;
  boardExists = false;
  head = 0;
  notified = 0;
};

export const boardIsRecreated = () => {
  if (boardExists || generation === 3) return;
  boardExists = true;
  generation += 1;
};

/** @fair */
export const refreshBoardList = () => {
  if (!boardExists) following = false;
  else if (!following) {
    following = true;
    cursor = 0;
    cursorGeneration = 0;
  }
};

/** @fair */
export const poll = () => {
  if (!following || !boardExists) return;
  if (cursorGeneration !== 0 && cursorGeneration !== generation) {
    cursor = 0;
  } else if (cursor < head) {
    cursor = head;
    notified = head;
  }
  cursorGeneration = generation;
};

const everyReviewIsNotified = () => !boardExists || notified === head;

/** @leadsTo everyReviewIsNotified */
export const reviewIsWaiting = () => boardExists && notified < head;
