import { Effect } from "effect";
import type { AckMarkRequest, Caller, DeskEvent, UpdateMarkRequest } from "../domain/api.ts";
import { markAuthorKind, markFeedbackSeq, type MarkRecord, type MarkTarget } from "../domain/mark-record.ts";
import type { MarkId } from "../domain/board-ids.ts";
import type { Bounds } from "../domain/geo.ts";
import { markSummaryView } from "../domain/mark-views.ts";
import { ForbiddenError } from "../ports/errors.ts";
import { CaptureService } from "../ports/capture.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { commitAndPublish, drainUserFeedback, nowIso, requireScope } from "./feedback.ts";
import { renderedCard } from "./instances.ts";
import { markEvent, requireMarkText, requireTargetRef, cardStateOf } from "./mark-checks.ts";

const changeMark = Effect.fn(function* (
  id: MarkId,
  change: (latest: MarkRecord) => MarkRecord,
  type: DeskEvent["type"],
  caller: Caller,
) {
  const store = yield* BoardStore;
  const update = yield* commitAndPublish(store.updateMark, [id, change], type, caller, (result) =>
    result?.changed ? markEvent(result.mark) : null,
  );
  return update && markSummaryView(update.mark);
});

type MarkEdit = typeof UpdateMarkRequest.Type;

const mergeMarkUpdate = (mark: MarkRecord, { noteSize, ...rest }: MarkEdit): MarkRecord => {
  const { noteSize: current, feedbackSeq: _feedbackSeq, ...base } = { ...mark, ...rest };
  const size = noteSize === undefined ? current : noteSize;
  return size == null ? base : { ...base, noteSize: size };
};

const isRepin = (from: MarkTarget, to: MarkTarget): boolean =>
  from.cardId !== to.cardId ||
  from.element?.selector !== to.element?.selector ||
  from.element?.view?.rev !== to.element?.view?.rev;

const withCardState = (
  { cardRev: _cardRev, view: _view, ...mark }: MarkRecord,
  state: Pick<MarkRecord, "cardRev" | "view">,
): MarkRecord => ({ ...mark, ...state });

const requireEditor = (mark: MarkRecord, caller: Caller, action: string): Effect.Effect<void, ForbiddenError> =>
  caller.kind === "human" || (markAuthorKind(mark) === "agent" && mark.author === caller.instance)
    ? Effect.void
    : Effect.fail(
        new ForbiddenError({
          message: `Only humans may ${action} mark ${mark.id}; agents may ${action} only their own notes.`,
        }),
      );

export const updateMark = Effect.fn(function* (id: MarkId, req: MarkEdit, caller: Caller) {
  yield* requireScope(caller, "edit");
  if (req.text !== undefined) yield* requireMarkText(req.text);
  const store = yield* BoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  yield* requireEditor(mark, caller, "edit");
  if (req.target !== undefined) {
    const board = yield* readBoardMeta(store);
    yield* requireTargetRef(req.target, board);
    if (isRepin(mark.target, req.target)) {
      const state = yield* cardStateOf(req.target, board);
      return yield* changeMark(
        id,
        (latest) => withCardState(mergeMarkUpdate(latest, req), state),
        "mark.updated",
        caller,
      );
    }
  }
  return yield* changeMark(id, (latest) => mergeMarkUpdate(latest, req), "mark.updated", caller);
});

type AckRequest = typeof AckMarkRequest.Type;

const isRepeatAck = (mark: MarkRecord, req: AckRequest, caller: Caller): boolean =>
  req.body === undefined &&
  req.commitSha === undefined &&
  mark.replies.findLast((reply) => reply.instance === caller.instance)?.status === req.status;

export const ackMark = Effect.fn(function* (id: MarkId, req: AckRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const reply = {
    instance: caller.instance,
    status: req.status,
    body: req.body ?? null,
    commitSha: req.commitSha ?? null,
    at: yield* nowIso,
  };
  const mark = yield* changeMark(
    id,
    (latest) =>
      isRepeatAck(latest, req, caller)
        ? latest
        : { ...latest, feedbackSeq: markFeedbackSeq(latest), replies: [...latest.replies, reply] },
    "mark.acked",
    caller,
  );
  return mark && { mark, userFeedback: yield* drainUserFeedback(caller) };
});

export const resolveMark = Effect.fn(function* (id: MarkId, caller: Caller) {
  yield* requireScope(caller, "edit");
  const store = yield* BoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  yield* requireEditor(mark, caller, "resolve");
  const resolvedAt = yield* nowIso;
  return yield* changeMark(
    id,
    (latest) => (latest.status === "resolved" ? latest : { ...latest, status: "resolved", resolvedAt }),
    "mark.resolved",
    caller,
  );
});

export const getCanvasShot = Effect.fn(function* (bounds: Bounds, caller: Caller) {
  yield* requireScope(caller, "read");
  const board = yield* (yield* BoardStore).snapshot();
  return yield* (yield* CaptureService).renderCanvas(board, bounds);
});

export const getMarkCropPng = Effect.fn(function* (id: MarkId) {
  const board = yield* (yield* BoardStore).snapshot();
  const mark = board.marks.find((item) => item.id === id);
  if (mark === undefined) return null;
  const capture = yield* CaptureService;
  const cards = yield* Effect.forEach(board.cards, (card) =>
    card.id === mark.target.cardId ? renderedCard(card) : Effect.succeed(card),
  );
  return yield* capture.renderMarkCrop(mark, { ...board, cards });
});
