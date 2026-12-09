import { Duration, Effect, Option, Stream } from "effect";
import type { AckMarkRequest, Caller, CreateMarkRequest, ListMarksQuery, UpdateMarkRequest } from "../domain/api.ts";
import type { MarkId, MarkRecord, MarkTarget } from "../domain/board.ts";
import { MAX_MARK_TEXT } from "../domain/limits.ts";
import { sceneHasTarget } from "../domain/mark-targets.ts";
import { markSummaryView } from "../domain/views.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";
import { CaptureService } from "../ports/capture.ts";
import { EventBus } from "../ports/events.ts";
import { GitBoardStore } from "../ports/git-store.ts";
import { drainUserFeedback, nowIso, publishEvent, requireHuman, requireScope } from "./feedback.ts";

const DEFAULT_MARK_LIMIT = 50;

type MarkQuery = typeof ListMarksQuery.Type;

const matchesQuery = (mark: MarkRecord, query: MarkQuery): boolean => {
  const status = query.status ?? "open";
  return (
    (status === "all" || mark.status === status) &&
    (query.cardId === undefined || mark.target.cardId === query.cardId) &&
    mark.seq > (query.since ?? 0)
  );
};

/** `nextSeq` sits just below the first mark left off a truncated page (else the board seq), so `since=nextSeq` never skips one. */
export const listMarks = Effect.fn(function* (query: MarkQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* GitBoardStore;
  const board = yield* store.snapshot();
  const limit = query.limit ?? DEFAULT_MARK_LIMIT;
  const matched = board.marks.filter((mark) => matchesQuery(mark, query)).toSorted((a, b) => a.seq - b.seq);
  const page = matched.slice(0, limit);
  const overflow = matched[limit];
  const nextSeq = overflow === undefined ? board.seq : overflow.seq - 1;
  return { items: page.map(markSummaryView), nextSeq };
});

/**
 * Undelivered human marks (the delivered-once `userFeedback[]` cursor) right away, else the first ones any later
 * board event brings within `waitSeconds`. Times out with `items: []`.
 */
export const waitForFeedback = Effect.fn(function* (waitSeconds: number, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* GitBoardStore;
  const bus = yield* EventBus;
  const { seq } = yield* store.snapshot();
  const ready = yield* drainUserFeedback(caller);
  const items =
    ready.length === 0
      ? yield* bus.subscribe(seq, null).pipe(
          Stream.mapEffect(() => drainUserFeedback(caller)),
          Stream.filter((fresh) => fresh.length !== 0),
          Stream.runHead,
          Effect.timeoutOption(Duration.seconds(waitSeconds)),
          Effect.map((found) => Option.getOrElse(Option.flatten(found), () => [])),
        )
      : ready;
  return { items, nextSeq: (yield* store.snapshot()).seq };
});

const requireMarkText = (text: string): Effect.Effect<void, BadRequestError> =>
  text.length <= MAX_MARK_TEXT
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `Mark text is ${text.length} chars; the limit is ${MAX_MARK_TEXT}.`,
          issues: [{ path: "text", message: `at most ${MAX_MARK_TEXT} chars` }],
        }),
      );

/** A `ref` must name an object on the board, and `cardId` must be its id for a `card` ref and `null` otherwise. */
const requireTargetRef = Effect.fn(function* ({ ref, cardId }: MarkTarget) {
  if (ref === undefined) return;
  const expected = ref.kind === "card" ? ref.id : null;
  if (cardId !== expected) {
    return yield* new BadRequestError({
      message: `target.cardId must be ${JSON.stringify(expected)} for a ${ref.kind} ref.`,
      issues: [{ path: "target.cardId", message: `expected ${JSON.stringify(expected)}` }],
    });
  }
  const store = yield* GitBoardStore;
  const board = yield* store.snapshot();
  if (!sceneHasTarget(board, ref)) {
    return yield* new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` });
  }
});

export const createMark = Effect.fn(function* (req: typeof CreateMarkRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "create marks");
  yield* requireMarkText(req.text);
  yield* requireTargetRef(req.target);
  const store = yield* GitBoardStore;
  const id = yield* store.nextMarkId();
  const createdAt = yield* nowIso;
  const saved = yield* store.saveMark({
    id,
    author: caller.instance,
    status: "open",
    text: req.text,
    ...(req.tone === undefined ? {} : { tone: req.tone }),
    ...(req.noteSize === undefined ? {} : { noteSize: req.noteSize }),
    target: req.target,
    anchor: req.anchor,
    strokes: req.strokes,
    shapes: req.shapes,
    replies: [],
    createdAt,
    resolvedAt: null,
  });
  yield* publishEvent("mark.created", caller, { seq: saved.seq, cardId: saved.target.cardId, markId: saved.id });
  return markSummaryView(saved);
});

type MarkUpdate = typeof UpdateMarkRequest.Type;

/** `req` merged onto `mark`: omitted keys keep their value and `noteSize: null` drops a manual resize. */
const mergeMarkUpdate = (mark: MarkRecord, { noteSize, ...rest }: MarkUpdate): Omit<MarkRecord, "seq"> => {
  const { noteSize: current, ...base } = { ...mark, ...rest };
  const size = noteSize === undefined ? current : noteSize;
  return size == null ? base : { ...base, noteSize: size };
};

/** Merges a sticky-note edit onto the stored mark; omitted keys keep their current value. */
export const updateMark = Effect.fn(function* (id: MarkId, req: MarkUpdate, caller: Caller) {
  yield* requireHuman(caller, "edit marks");
  if (req.text !== undefined) yield* requireMarkText(req.text);
  if (req.target !== undefined) yield* requireTargetRef(req.target);
  const store = yield* GitBoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  const saved = yield* store.saveMark(mergeMarkUpdate(mark, req));
  yield* publishEvent("mark.updated", caller, { seq: saved.seq, cardId: saved.target.cardId, markId: saved.id });
  return markSummaryView(saved);
});

type AckRequest = typeof AckMarkRequest.Type;

/** A bare status ack that repeats the caller's latest status changes nothing; replies with a body or SHA always land. */
const isRepeatAck = (mark: MarkRecord, req: AckRequest, caller: Caller): boolean =>
  req.body === undefined &&
  req.commitSha === undefined &&
  mark.replies.findLast((reply) => reply.instance === caller.instance)?.status === req.status;

const appendReply = Effect.fn(function* (mark: MarkRecord, req: AckRequest, caller: Caller) {
  const store = yield* GitBoardStore;
  const at = yield* nowIso;
  const reply = {
    instance: caller.instance,
    status: req.status,
    body: req.body ?? null,
    commitSha: req.commitSha ?? null,
    at,
  };
  const saved = yield* store.saveMark({ ...mark, replies: [...mark.replies, reply] });
  yield* publishEvent("mark.acked", caller, { seq: saved.seq, cardId: saved.target.cardId, markId: saved.id });
  return saved;
});

/** Records `seen_by` for the caller; agents never resolve, so the mark's own status is untouched. */
export const ackMark = Effect.fn(function* (id: MarkId, req: AckRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  const saved = isRepeatAck(mark, req, caller) ? mark : yield* appendReply(mark, req, caller);
  return { mark: markSummaryView(saved), userFeedback: yield* drainUserFeedback(caller) };
});

export const resolveMark = Effect.fn(function* (id: MarkId, caller: Caller) {
  yield* requireHuman(caller, "resolve marks; agents ack with status='addressed'");
  const store = yield* GitBoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  if (mark.status === "resolved") return markSummaryView(mark);
  const resolvedAt = yield* nowIso;
  const saved = yield* store.saveMark({ ...mark, status: "resolved", resolvedAt });
  yield* publishEvent("mark.resolved", caller, { seq: saved.seq, cardId: saved.target.cardId, markId: saved.id });
  return markSummaryView(saved);
});

export const getMarkCropPng = Effect.fn(function* (id: MarkId) {
  const store = yield* GitBoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  const cardId = mark.target.cardId;
  const card = cardId === null ? null : yield* store.getCard(cardId);
  const { palette } = yield* store.snapshot();
  const capture = yield* CaptureService;
  return yield* capture.renderMarkCrop(mark, card, palette);
});
