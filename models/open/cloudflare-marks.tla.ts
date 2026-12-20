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
  note: "first" | "second";
  seq: number;
  /** The seq of the last human change. */
  feedbackSeq: number;
}

let seq = 0;
/** The human's open marks. Ids are `m` plus the highest number on the Board, plus one. */
let m1: Mark | null = null;
let agentCursor = 0;
let deliveries = { first: 0, second: 0 };
let isResolved = false;
let restored = false;
let acks = 0;
/** The note the agent saw when it was handed `m1`. */
let agentMeans: "first" | "second" | null = null;

export const humanDraws = () => {
  if (m1 !== null || isResolved) return;
  seq += 1;
  m1 = { note: restored ? "second" : "first", seq, feedbackSeq: seq };
};

/** Restores the snapshot from before the mark. `nextMarkId` then counts from the marks that are left. */
export const restoreEmptyBoard = () => {
  if (m1 === null || restored) return;
  m1 = null;
  seq += 1;
  restored = true;
};

export const agentWritesCard = () => {
  if (m1 === null || isResolved || m1.feedbackSeq <= agentCursor) return;
  agentCursor = m1.feedbackSeq;
  deliveries[m1.note] += 1;
  agentMeans = m1.note;
};

/** `replyMark` gives the mark a new seq. The reply can come from any agent. */
export const anAgentAcks = () => {
  if (m1 === null || acks === 2) return;
  seq += 1;
  m1 = { ...m1, seq };
  acks += 1;
};

export const humanResolves = () => {
  if (m1 === null) return;
  isResolved = true;
};

export const eachMarkIsDeliveredOnce = () => deliveries.first <= 1 && deliveries.second <= 1;

export const markIdKeepsItsMeaning = () => m1 === null || m1.note === "first" || agentMeans !== "first";
