/**
 * Models `syncFollowers` and `followBoard` in `src/adapters/mcp/channel.ts` while a board is deleted and created again
 * under the same id. The server keys events by board directory (`src/adapters/kyber/events.ts`), so an open stream
 * survives both, and its cursor keeps the old board's seq. Each action is one server transaction or one list response.
 *
 * Left out: several boards, dropped streams, and `--since`.
 */
let exists = true;
let generation: 1 | 2 = 1;
/** Seq of the newest review on the current board; a new board starts again at 0. */
let reviewSeq = 2;
let following = true;
let cursor = 2;
let heardNewReview = false;

export const deleteBoard = () => {
  if (!exists || generation === 2) return;
  exists = false;
  reviewSeq = 0;
};

export const recreateBoard = () => {
  if (exists) return;
  exists = true;
  generation = 2;
};

export const submitReview = () => {
  if (!exists || generation === 1 || reviewSeq === 1) return;
  reviewSeq = 1;
};

/** @fair */
export const refreshBoards = () => {
  if (following && !exists) following = false;
  else if (!following && exists) {
    following = true;
    cursor = 0;
  }
};

/** @fair */
export const deliver = () => {
  if (!following || !exists || reviewSeq <= cursor) return;
  cursor = reviewSeq;
  heardNewReview = true;
};

const isHeard = () => heardNewReview;

/** @leadsTo isHeard */
export const reviewOnNewBoard = () => generation === 2 && reviewSeq === 1;
