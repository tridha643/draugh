/**
 * Models `events/poll` for reviews: `pollWindow` and `poll` in `src/adapters/mcp/events.ts` over `reviews` in
 * `src/adapters/kyber/events.ts`. The page and its head come from one SQL statement, so a poll is one step. Other clients
 * save reviews and card edits between polls.
 *
 * Left out: `maxAgeMs`, mark lookups, and board recreation, which `boardGeneration` reports.
 */
const LAST_SEQ = 5;

/** `true` marks a review, `false` any other event. The seq is the index plus one. */
let log: boolean[] = [];
let cursor = 0;
let heard: number[] = [];

/** Page size in SQL (50), and the caller's smaller `maxEvents`. */
const PAGE = 2;

export const save = (isReview: boolean) => {
  if (log.length >= LAST_SEQ) return;
  log = [...log, isReview];
};

export const poll = (maxEvents: 1 | 2) => {
  const found = log.map((isReview, index) => (isReview ? index + 1 : 0)).filter((seq) => seq > cursor);
  const next = found.length > PAGE ? found[PAGE] : null;
  const head = next === null ? log.length : next - 1;
  const matched = found.slice(0, PAGE);
  const batch = matched.slice(0, maxEvents);
  heard = [...heard, ...batch];
  cursor = matched.length > maxEvents ? batch[batch.length - 1] : Math.max(cursor, head);
};

export const everyReviewUpToCursorIsHeardOnce = () => {
  const expected = log.map((isReview, index) => (isReview ? index + 1 : 0)).filter((seq) => seq > 0 && seq <= cursor);
  return expected.length === heard.length && expected.every((seq, index) => seq === heard[index]);
};
