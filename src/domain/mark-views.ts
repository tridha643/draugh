import {
  markAuthorKind,
  type AckStatus,
  type AuthorKind,
  type LineRange,
  type MarkRecord,
  type MarkStatus,
  type MarkTarget,
  type MarkTone,
  type NoteSize,
  type PickedView,
} from "./mark-record.ts";
import type { InstanceId, MarkId } from "./board-ids.ts";
import type { Point } from "./geo.ts";
import { MAX_MARK_TEXT } from "./limits.ts";

interface MarkReplySummary {
  readonly instance: InstanceId;
  readonly status: AckStatus;
  readonly body: string;
  readonly at: string;
}

export interface MarkSummaryView {
  readonly id: MarkId;
  readonly seq: number;
  readonly status: MarkStatus;
  readonly author: InstanceId;
  readonly authorKind: AuthorKind;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly tone?: MarkTone;
  readonly noteSize?: NoteSize;
  readonly target: MarkTarget;
  readonly cardRev?: number;
  readonly view?: typeof PickedView.Type;
  readonly lineRange?: LineRange;
  readonly anchor: Point;
  readonly strokeCount: number;
  readonly shapeCount: number;
  readonly seenBy: Readonly<Record<string, AckStatus>>;
  readonly replyCount: number;
  readonly latestReply?: MarkReplySummary;
  readonly replies?: ReadonlyArray<MarkReplySummary>;
  readonly cropUrl: string;
  readonly createdAt: string;
  readonly submittedAt?: string | null;
  readonly resolvedAt: string | null;
}

export interface SubmitFeedbackView {
  readonly seq: number;
  readonly submittedAt: string;
  readonly markIds: ReadonlyArray<MarkId>;
  readonly count: number;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

export const truncateText = (text: string, cap: number): string => {
  if (text.length <= cap) return text;
  const end = isHighSurrogate(text.charCodeAt(cap - 1)) ? cap - 1 : cap;
  return text.slice(0, end);
};

const EMPTY_SEEN_BY: Readonly<Record<string, AckStatus>> = {};

const latestAckByInstance = (mark: MarkRecord): Readonly<Record<string, AckStatus>> =>
  mark.replies.length === 0
    ? EMPTY_SEEN_BY
    : Object.fromEntries(mark.replies.map((reply) => [reply.instance, reply.status]));

const repliesOf = (mark: MarkRecord): ReadonlyArray<MarkReplySummary> =>
  mark.replies.flatMap((reply) =>
    reply.body === null || reply.body.trim() === ""
      ? []
      : [
          {
            instance: reply.instance,
            status: reply.status,
            body: truncateText(reply.body, MAX_MARK_TEXT),
            at: reply.at,
          },
        ],
  );

export const markSummaryView = (mark: MarkRecord): MarkSummaryView => {
  const textTruncated = mark.text.length > MAX_MARK_TEXT;
  const replies = repliesOf(mark);
  const latestReply = replies.at(-1);
  return {
    id: mark.id,
    seq: mark.seq,
    status: mark.status,
    author: mark.author,
    authorKind: markAuthorKind(mark),
    text: truncateText(mark.text, MAX_MARK_TEXT),
    textTruncated,
    ...(mark.tone === undefined ? {} : { tone: mark.tone }),
    ...(mark.noteSize === undefined ? {} : { noteSize: mark.noteSize }),
    target: mark.target,
    ...(mark.cardRev === undefined ? {} : { cardRev: mark.cardRev }),
    ...(mark.view === undefined ? {} : { view: mark.view }),
    ...(mark.lineRange === undefined ? {} : { lineRange: mark.lineRange }),
    anchor: mark.anchor,
    strokeCount: mark.strokes.length,
    shapeCount: mark.shapes.length,
    seenBy: latestAckByInstance(mark),
    replyCount: mark.replies.length,
    ...(latestReply === undefined ? {} : { latestReply, replies }),
    cropUrl: `/v1/marks/${mark.id}/crop.png`,
    createdAt: mark.createdAt,
    ...(mark.submittedAt === undefined ? {} : { submittedAt: mark.submittedAt }),
    resolvedAt: mark.resolvedAt,
  };
};
