import type { ReviewTurn } from "./workspace.ts";

export interface HeldRow {
  readonly thread: string | null;
  readonly wasReceiver: string | null;
  readonly wasSeq: string | null;
  readonly receiver: string | null;
  readonly seq: string | null;
}

// why: a session asks every few seconds, so one that has been silent for this long has ended.
export const RECEIVER_SECONDS = 60;
export const SEEN_SECONDS = 15;

const resumeSeq = (row: HeldRow, receiver: string, seq: number | null): number => {
  if (seq === null) return Number(row.seq);
  // why: a session that takes over must skip what the last one was handed.
  return row.wasReceiver === receiver ? seq : Math.max(seq, Number(row.wasSeq));
};

export const turnOf = (row: HeldRow | undefined, receiver: string, seq: number | null): ReviewTurn => {
  if (row?.thread) return { isReceiver: false, seq: Number(row.thread) };
  // why: a Board that was never saved has no row to hold, and no reviews either.
  if (!row?.seq) return { isReceiver: true, seq };
  if (row.receiver !== receiver) return { isReceiver: false, seq: Number(row.seq) };
  return { isReceiver: true, seq: resumeSeq(row, receiver, seq) };
};
