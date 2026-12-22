// why: each read is one SQL statement, so it sees one snapshot and is one step. `WINDOW` scales down the 1,000-event limit. Not checked: review polls and event filters.
const LAST_SEQ = 5;
const WINDOW = 2;

let head = 0;
let pollCursor = 0;
let pollMissed = false;
let pollSaidTruncated = false;
let streamState: "waiting" | "reading" = "waiting";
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

export const streamSkipsNothing = () => streamed.every((seq, index) => seq === index + 1);

// why: Kyber won't signal again until another event is saved, so nothing may be left unread.
export const streamWaitsOnlyWhenCaughtUp = () =>
  streamState !== "waiting" || signalledHead !== head || streamCursor() === head;
