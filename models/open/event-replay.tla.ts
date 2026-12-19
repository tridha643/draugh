/**
 * Models two readers of `eventLog` in `src/adapters/kyber/events.ts` that fall behind: `events/poll`
 * (`src/adapters/mcp/events.ts`) and a live stream. Both read the newest events after a cursor, capped at 1,000 rows. Each
 * read is one SQL statement, so it sees one snapshot and is one step.
 *
 * Left out: review polls, which page through the whole log (see `review-poll.tla.ts`), and event filters.
 */
const LAST_SEQ = 4;
/** The `limit 1000` in both queries, scaled down. */
const WINDOW = 2;

let head = 0;
let pollCursor = 0;
let pollMissed = false;
let pollSaidTruncated = false;
let streamCursor = 0;
let streamMissed = false;

export const save = () => {
  if (head >= LAST_SEQ) return;
  head += 1;
};

const oldestKept = () => (head > WINDOW ? head - WINDOW + 1 : 1);

export const poll = () => {
  if (pollCursor === head) return;
  const floor = oldestKept() - 1;
  if (pollCursor < floor) {
    pollMissed = true;
    pollSaidTruncated = true;
  }
  pollCursor = head;
};

export const readStream = () => {
  if (streamCursor === head) return;
  if (streamCursor < oldestKept() - 1) streamMissed = true;
  streamCursor = head;
};

export const pollReportsEveryGap = () => !pollMissed || pollSaidTruncated;

/** A stream has no `truncated` flag, so a gap is invisible to the client. */
export const streamHasNoSilentGap = () => !streamMissed;
