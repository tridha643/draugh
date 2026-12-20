/**
 * Models `syncCursors` and `nextPage` in `src/adapters/mcp/channel.ts` while a board is deleted and created again
 * under the same id. Listing boards and polling one are separate requests, so the board can change between them. A poll
 * returns the board's generation with the reviews after the cursor, and a new generation restarts the cursor at 0.
 *
 * Left out: several boards, failed requests, and `--since`.
 */
const LAST_SEQ = 3;

let exists = true;
let generation: 1 | 2 = 1;
/** Seq of the newest review on the current board; a new board starts again at 0. */
let head = 2;
/** The board's entry in `Cursors`, or `null` while it is not followed. */
let cursor: { seq: number; generation: 0 | 1 | 2 } | null = { seq: 2, generation: 1 };
/** Reviews heard on the new board. */
let heard: number[] = [];

export const deleteBoard = () => {
  if (!exists || generation === 2) return;
  exists = false;
  head = 0;
};

export const recreateBoard = () => {
  if (exists) return;
  exists = true;
  generation = 2;
};

export const submitReview = () => {
  if (!exists || generation === 1 || head === LAST_SEQ) return;
  head += 1;
};

/** @fair */
export const listBoards = () => {
  if (!exists) cursor = null;
  else if (cursor === null) cursor = { seq: 0, generation: 0 };
};

/** @fair */
export const poll = () => {
  if (cursor === null || !exists) return;
  if (cursor.generation !== 0 && cursor.generation !== generation) {
    cursor = { seq: 0, generation };
    return;
  }
  for (let seq = cursor.seq + 1; seq <= head; seq += 1) heard = [...heard, seq];
  cursor = { seq: Math.max(cursor.seq, head), generation };
};

export const reviewsAreHeardInOrderOnce = () => heard.every((seq, index) => seq === index + 1);

const everyReviewIsHeard = () => heard.length === head;

/** @leadsTo everyReviewIsHeard */
export const reviewOnNewBoardWaits = () => generation === 2 && heard.length < head;
