// why: listing Boards and polling one are separate requests, so the Board can change between them. Not checked: several Boards, failed requests and `--since`.
const LAST_SEQ = 3;

let exists = true;
let generation: 1 | 2 = 1;
let head = 2;
let cursor: { seq: number; generation: 0 | 1 | 2 } | null = { seq: 2, generation: 1 };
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
