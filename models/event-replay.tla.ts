/**
 * Models two readers of `eventLog` in `src/adapters/kyber/events.ts` that fall behind: `events/poll`
 * (`src/adapters/mcp/events.ts`) and a live stream. Both read at most 1,000 events after a cursor. A poll takes the
 * newest ones. A stream takes the oldest ones and waits for Kyber's next signal only after a page that isn't full. Each
 * read is one SQL statement, so it sees one snapshot and is one step.
 *
 * Left out: review polls, which page through the whole log (see `review-poll.tla.ts`), and event filters.
 */
const LAST_SEQ = 5;
/** The 1,000-event limit in both queries, scaled down. */
const WINDOW = 2;

let head = 0;
let pollCursor = 0;
let pollMissed = false;
let pollSaidTruncated = false;
let streamState: "waiting" | "reading" = "waiting";
/** The head Kyber last signalled to the stream. */
let signalledHead = 0;
let streamed: number[] = [];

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

export const signalStream = () => {
  if (streamState !== "waiting" || signalledHead === head) return;
  signalledHead = head;
  streamState = "reading";
};

const streamCursor = () => (streamed.length === 0 ? 0 : streamed[streamed.length - 1]);

export const readStreamPage = () => {
  if (streamState !== "reading") return;
  const cursor = streamCursor();
  const page = [cursor + 1, cursor + 2].filter((seq) => seq <= head);
  streamed = [...streamed, ...page];
  if (page.length < WINDOW) streamState = "waiting";
};

export const pollReportsEveryGap = () => !pollMissed || pollSaidTruncated;

/** A stream has no `truncated` flag, so a gap would be invisible to the client. */
export const streamSkipsNothing = () => streamed.every((seq, index) => seq === index + 1);

/** Kyber won't signal again until another event is saved, so nothing may be left unread. */
export const streamWaitsOnlyWhenCaughtUp = () =>
  streamState !== "waiting" || signalledHead !== head || streamCursor() === head;
