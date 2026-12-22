import { Schema } from "effect";
import { MARK_TARGET_KINDS, MARK_TONES, NOTE_SIZE_BOUNDS } from "./board-values.ts";
import { MAX_CONTROLS } from "./card-props.ts";
import { CardId, InstanceId, MarkId, Seq } from "./board-ids.ts";

export const MARK_STATUSES = ["open", "resolved"] as const;
const MarkStatus = Schema.Literals(MARK_STATUSES);
export type MarkStatus = typeof MarkStatus.Type;

export const MarkTone = Schema.Literals(MARK_TONES);
export type MarkTone = typeof MarkTone.Type;

const AUTHOR_KINDS = ["human", "agent"] as const;
export const AuthorKind = Schema.Literals(AUTHOR_KINDS);
export type AuthorKind = typeof AuthorKind.Type;

export const ACK_STATUSES = ["seen", "working", "addressed"] as const;
export const AckStatus = Schema.Literals(ACK_STATUSES);
export type AckStatus = typeof AckStatus.Type;

export const Extent = Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0)));

export const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });

export const NoteSize = Schema.Struct({
  w: Schema.Finite.pipe(Schema.check(Schema.isBetween(NOTE_SIZE_BOUNDS.w))),
  h: Schema.Finite.pipe(Schema.check(Schema.isBetween(NOTE_SIZE_BOUNDS.h))),
});
export type NoteSize = typeof NoteSize.Type;

const StrokePoint = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  pressure: Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
});

export const InkStroke = Schema.Struct({ id: Schema.String, points: Schema.Array(StrokePoint), size: Extent });

export const RoughShape = Schema.Struct({
  id: Schema.String,
  shape: Schema.Literals(["rect", "ellipse", "line", "arrow"]),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  seed: Schema.Int,
  hachure: Schema.Boolean,
});

export const cappedString = (max: number) => Schema.String.pipe(Schema.check(Schema.isMaxLength(max)));

const MAX_ELEMENT_STYLES = 24;

export const PickedView = Schema.Struct({
  rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
  props: Schema.Record(cappedString(40), Schema.Union([Schema.Boolean, Schema.Finite, cappedString(80)])).pipe(
    Schema.check(Schema.isMaxProperties(MAX_CONTROLS)),
  ),
  component: Schema.optionalKey(
    Schema.Struct({ id: CardId, rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))) }),
  ),
});

export const MarkElement = Schema.Struct({
  selector: cappedString(240),
  tag: cappedString(40),
  textSnippet: cappedString(240),
  outerHtmlSnippet: cappedString(600),
  view: Schema.optionalKey(PickedView),
  styles: Schema.optionalKey(
    Schema.Record(cappedString(40), cappedString(160)).pipe(Schema.check(Schema.isMaxProperties(MAX_ELEMENT_STYLES))),
  ),
  rect: Schema.optionalKey(Schema.Struct({ x: Schema.Finite, y: Schema.Finite, w: Schema.Finite, h: Schema.Finite })),
});

export const MarkTargetKind = Schema.Literals(MARK_TARGET_KINDS);
export type MarkTargetKind = typeof MarkTargetKind.Type;

export const MarkTargetRef = Schema.Struct({
  kind: MarkTargetKind,
  id: Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 140))),
});
export type MarkTargetRef = typeof MarkTargetRef.Type;

export const MarkTarget = Schema.Struct({
  cardId: Schema.NullOr(CardId),
  x: Schema.Finite,
  y: Schema.Finite,
  w: Schema.Finite,
  h: Schema.Finite,
  element: Schema.optionalKey(MarkElement),
  ref: Schema.optionalKey(MarkTargetRef),
});
export type MarkTarget = typeof MarkTarget.Type;

const MarkReply = Schema.Struct({
  instance: InstanceId,
  status: AckStatus,
  body: Schema.NullOr(Schema.String),
  commitSha: Schema.NullOr(Schema.String),
  at: Schema.String,
});

const LineNumber = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)));

export const LineRange = Schema.Struct({ start: LineNumber, end: LineNumber });
export type LineRange = typeof LineRange.Type;

export const MarkRecord = Schema.Struct({
  id: MarkId,
  idempotencyKey: Schema.optionalKey(Schema.String),
  seq: Seq,
  feedbackSeq: Schema.optionalKey(Seq),
  author: InstanceId,
  authorKind: Schema.optionalKey(AuthorKind),
  status: MarkStatus,
  text: Schema.String,
  tone: Schema.optionalKey(MarkTone),
  noteSize: Schema.optionalKey(NoteSize),
  target: MarkTarget,
  cardRev: Schema.optionalKey(Schema.Int),
  view: Schema.optionalKey(PickedView),
  lineRange: Schema.optionalKey(LineRange),
  anchor: Point,
  strokes: Schema.Array(InkStroke),
  shapes: Schema.Array(RoughShape),
  replies: Schema.Array(MarkReply),
  createdAt: Schema.String,
  submittedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  resolvedAt: Schema.NullOr(Schema.String),
});
export type MarkRecord = typeof MarkRecord.Type;

export const markFeedbackSeq = (mark: Pick<MarkRecord, "seq" | "feedbackSeq">): number => mark.feedbackSeq ?? mark.seq;

export const markAuthorKind = (mark: Pick<MarkRecord, "authorKind">): AuthorKind => mark.authorKind ?? "human";
