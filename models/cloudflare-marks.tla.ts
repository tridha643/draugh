/**
 * Models one human mark on the Cloudflare host while an agent works and the Board is restored: `replyMark`,
 * `resolveMark`, `createMark`, `restoreBoard` and `drainFeedback` in
 * `scripts/cloudflare/board-storage.mjs`. Each runs in one `transactionSync`, and `putCard` drains feedback without
 * yielding, so each is one step.
 *
 * The rules come from `CONTEXT.md` (Mark, Delivered-Once) and `docs/api-contract.md` (Writes). Left out: submitted
 * reviews, mark edits, agent notes, and several open marks.
 */
interface Mark {
  id: 1 | 2;
  note: "first" | "second";
  seq: number;
  /** The seq of the last human change. */
  feedbackSeq: number;
}

let seq = 0;
let mark: Mark | null = null;
/** Survives a restore, so ids never repeat. */
let markCounter: 0 | 1 | 2 = 0;
let agentCursor = 0;
let deliveries = { first: 0, second: 0 };
let isResolved = false;
let restored = false;
let acks = 0;
/** The mark the agent was handed last. It replies by id. */
let agentMeans: Mark | null = null;

export const humanDraws = () => {
  if (mark !== null || isResolved) return;
  seq += 1;
  markCounter = markCounter === 0 ? 1 : 2;
  mark = { id: markCounter, note: restored ? "second" : "first", seq, feedbackSeq: seq };
};

/** Restores the snapshot from before the mark. */
export const restoreEmptyBoard = () => {
  if (mark === null || restored) return;
  mark = null;
  seq += 1;
  restored = true;
};

export const agentWritesCard = () => {
  if (mark === null || isResolved || mark.feedbackSeq <= agentCursor) return;
  agentCursor = mark.feedbackSeq;
  deliveries[mark.note] += 1;
  agentMeans = { ...mark };
};

/** `replyMark` gives the mark a new seq. The reply can come from any agent. */
export const anAgentAcks = () => {
  if (mark === null || acks === 2) return;
  seq += 1;
  mark = { ...mark, seq };
  acks += 1;
};

export const humanResolves = () => {
  if (mark === null) return;
  isResolved = true;
};

export const eachMarkIsDeliveredOnce = () => deliveries.first <= 1 && deliveries.second <= 1;

export const markIdKeepsItsMeaning = () =>
  mark === null || agentMeans === null || mark.id !== agentMeans.id || mark.note === agentMeans.note;
