// why: listing Boards and polling one are separate requests, and the Board can be recreated between them. Not checked: several Boards, failed requests and a restart of the watch itself.
let boardExists = true;
let generation = 1;
let head = 0;
let notified = 0;
let following = true;
let cursor = 0;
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
