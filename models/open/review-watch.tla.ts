/**
 * Models `draugh watch --marks`, which `plugin/scripts/watch-marks.sh` keeps running: `followReviews`, `syncFollowers`
 * and `followBoard` in `src/adapters/mcp/channel.ts`. The Board list refreshes every 5 seconds and names Boards by id
 * only. A follower emits an event and moves its cursor without yielding, so reading the stream is one step.
 *
 * Every event here is a review. Left out: several Boards, failed requests (both loops retry them), and a restart of the
 * watch process itself, which starts at the current head.
 */
let boardExists = true;
let recreations = 0;
/** Highest event seq on the Board. A recreated Board starts again at 0. */
let head = 0;
let notified = 0;
let following = true;
let cursor = 0;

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
  if (boardExists || recreations === 2) return;
  boardExists = true;
  recreations += 1;
};

/** @fair */
export const refreshBoardList = () => {
  if (!boardExists) following = false;
  else if (!following) {
    following = true;
    cursor = 0;
  }
};

/**
 * `GET /v1/stream?since=<cursor>` returns only events after the cursor.
 * @fair
 */
export const readStream = () => {
  if (!following || !boardExists || cursor >= head) return;
  cursor = head;
  notified = head;
};

const everyReviewIsNotified = () => !boardExists || notified === head;

/** @leadsTo everyReviewIsNotified */
export const reviewIsWaiting = () => boardExists && notified < head;
