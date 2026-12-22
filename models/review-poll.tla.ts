// why: the page and its head come from one SQL statement, so a poll is one step. `PAGE` scales down the 50 reviews per page. Not checked: `maxAgeMs`, mark lookups and Board recreation.
const LAST_SEQ = 5;

let seqIsReview: boolean[] = [];
let cursor = 0;
let heard: number[] = [];

const PAGE = 2;

export const save = (isReview: boolean) => {
  if (seqIsReview.length >= LAST_SEQ) return;
  seqIsReview = [...seqIsReview, isReview];
};

export const poll = (maxEvents: 1 | 2) => {
  const found = seqIsReview.map((isReview, index) => (isReview ? index + 1 : 0)).filter((seq) => seq > cursor);
  const next = found.length > PAGE ? found[PAGE] : null;
  const head = next === null ? seqIsReview.length : next - 1;
  const matched = found.slice(0, PAGE);
  const batch = matched.slice(0, maxEvents);
  heard = [...heard, ...batch];
  cursor = matched.length > maxEvents ? batch[batch.length - 1] : Math.max(cursor, head);
};

export const everyReviewUpToCursorIsHeardOnce = () => {
  const expected = seqIsReview.map((isReview, index) => (isReview ? index + 1 : 0)).filter((seq) => seq > 0 && seq <= cursor);
  return expected.length === heard.length && expected.every((seq, index) => seq === heard[index]);
};
