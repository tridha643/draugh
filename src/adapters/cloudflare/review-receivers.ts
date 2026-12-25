import { RECEIVER_SECONDS, SEEN_SECONDS, turnOf } from "../../domain/review-turn.ts";
import type { ReviewListener } from "../../domain/workspace.ts";
import { NotFoundError } from "../../ports/errors.ts";

interface Receiver {
  readonly receiver: string;
  readonly seq: number;
  readonly seenAt: number;
}

export const boardNotFound = (boardId: string) => new NotFoundError({ message: `board ${boardId} not found` });

const nextReceiver = (was: Receiver, listener: ReviewListener, head: number, now: number): Receiver => {
  const { receiver, seq, claims } = listener;
  const silentSeconds = (now - was.seenAt) / 1000;
  const hasEnded = silentSeconds >= RECEIVER_SECONDS;
  const isStillHere = was.receiver === receiver && silentSeconds >= SEEN_SECONDS;
  if (!claims && !hasEnded && !isStillHere) return was;
  return { receiver, seq: hasEnded && seq === null ? head : was.seq, seenAt: now };
};

export const listenForReviews = (was: Receiver | null, listener: ReviewListener, head: number, now: number) => {
  const { receiver, seq } = listener;
  const held = was === null ? { receiver, seq: seq ?? head, seenAt: now } : nextReceiver(was, listener, head, now);
  const row = {
    thread: null,
    wasReceiver: was?.receiver ?? null,
    wasSeq: was === null ? null : String(was.seq),
    receiver: held.receiver,
    seq: String(held.seq),
  };
  return { held, turn: turnOf(row, receiver, seq) };
};
