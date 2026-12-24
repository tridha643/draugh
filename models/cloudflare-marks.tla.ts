// why: each call runs in one `transactionSync` without yielding, so it is one step. Not checked: restoring a Board that already held a mark, which the cursor can skip, submitted reviews, mark edits, agent notes and several open marks.
type Agent = "writer" | "other";
interface Mark {
  id: 1 | 2;
  note: "first" | "second";
  seq: number;
  feedbackSeq: number;
  writerAcked: boolean;
}

let seq = 0;
let mark: Mark | null = null;
let markCounter: 0 | 1 | 2 = 0;
let agentCursor = 0;
let deliveries = { first: 0, second: 0 };
let isResolved = false;
let restored = false;
let acks = 0;
let agentMeans: Mark | null = null;

export const humanDraws = () => {
  if (mark !== null || isResolved) return;
  seq += 1;
  markCounter = markCounter === 0 ? 1 : 2;
  mark = { id: markCounter, note: restored ? "second" : "first", seq, feedbackSeq: seq, writerAcked: false };
};

export const restoreEmptyBoard = () => {
  if (mark === null || restored) return;
  mark = null;
  seq += 1;
  restored = true;
};

export const agentWritesCard = () => {
  if (mark === null || isResolved || mark.writerAcked || mark.feedbackSeq <= agentCursor) return;
  agentCursor = mark.feedbackSeq;
  deliveries[mark.note] += 1;
  agentMeans = { ...mark };
};

export const anAgentAcks = (agent: Agent) => {
  if (mark === null || acks === 2) return;
  seq += 1;
  mark = { ...mark, seq, writerAcked: mark.writerAcked || agent === "writer" };
  acks += 1;
};

export const humanResolves = () => {
  if (mark === null) return;
  isResolved = true;
};

export const eachMarkIsDeliveredOnce = () => deliveries.first <= 1 && deliveries.second <= 1;

/** @always */
export const ackedMarkIsNotDelivered = (before: { mark: Mark | null; deliveries: { first: number; second: number } }) =>
  before.mark === null ||
  !before.mark.writerAcked ||
  (deliveries.first === before.deliveries.first && deliveries.second === before.deliveries.second);

export const markIdKeepsItsMeaning = () =>
  mark === null || agentMeans === null || mark.id !== agentMeans.id || mark.note === agentMeans.note;
