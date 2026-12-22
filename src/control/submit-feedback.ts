import { Duration, Effect, Stream } from "effect";
import type { Caller, SubmitFeedbackRequest } from "../domain/api.ts";
import { markAuthorKind, type MarkRecord } from "../domain/mark-record.ts";
import type { MarkId } from "../domain/board-ids.ts";
import { markDigest } from "../domain/events.ts";
import type { SubmitFeedbackView } from "../domain/mark-views.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";
import { EventBus } from "../ports/events.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import {
  commitAndPublish,
  nowIso,
  requireHuman,
  requireScope,
  takeUserFeedback,
  undeliveredMarks,
} from "./feedback.ts";

export const waitForFeedback = Effect.fn(function* (waitSeconds: number, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  const bus = yield* EventBus;
  const start = yield* readBoardMeta(store);
  if ((yield* undeliveredMarks(start, caller)).length === 0) {
    yield* bus.subscribe(start.seq, null).pipe(
      Stream.mapEffect(() => readBoardMeta(store)),
      Stream.mapEffect((board) => undeliveredMarks(board, caller)),
      Stream.filter((marks) => marks.length !== 0),
      Stream.runHead,
      Effect.timeoutOption(Duration.seconds(waitSeconds)),
    );
  }
  // why: taking the marks moves the cursor, so the timeout must never cut it short.
  const board = yield* readBoardMeta(store);
  return { items: yield* takeUserFeedback(board, caller), nextSeq: board.seq };
});

const isSubmittableHumanMark = (mark: MarkRecord): boolean =>
  markAuthorKind(mark) === "human" && mark.status === "open";

const resolveSubmittedMarks = (
  marks: ReadonlyArray<MarkRecord>,
  ids: ReadonlyArray<MarkId> | undefined,
): Effect.Effect<ReadonlyArray<MarkRecord>, BadRequestError | NotFoundError> => {
  if (ids === undefined) {
    return Effect.succeed(
      marks
        .filter((m) => isSubmittableHumanMark(m) && (m.submittedAt ?? null) === null)
        .toSorted((a, b) => a.seq - b.seq),
    );
  }
  const byId = new Map(marks.map((mark) => [mark.id, mark]));
  const picked: MarkRecord[] = [];
  for (const id of new Set(ids)) {
    const mark = byId.get(id);
    if (mark === undefined) return Effect.fail(new NotFoundError({ message: `Mark ${id} not found.` }));
    if (!isSubmittableHumanMark(mark)) {
      return Effect.fail(
        new BadRequestError({
          message: `Mark ${id} cannot be submitted; only open human marks can be sent to an agent.`,
          issues: [{ path: "markIds", message: `mark ${id} is not an open human mark` }],
        }),
      );
    }
    picked.push(mark);
  }
  return Effect.succeed(picked);
};

const commonCardId = (marks: ReadonlyArray<MarkRecord>) => {
  const cards = new Set(marks.map((mark) => mark.target.cardId));
  return cards.size === 1 ? (marks[0]?.target.cardId ?? null) : null;
};

export const submitFeedback = Effect.fn(function* (req: SubmitFeedbackRequest, caller: Caller) {
  yield* requireHuman(caller, "submit feedback");
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const selected = yield* resolveSubmittedMarks(board.marks, req.markIds);
  const trimmed = req.message?.trim();
  const message = trimmed === "" ? undefined : trimmed;
  const submittedAt = yield* nowIso;
  if (selected.length === 0 && message === undefined && req.idempotencyKey === undefined) {
    return { seq: board.seq, submittedAt, markIds: [], count: 0 } satisfies SubmitFeedbackView;
  }
  const receipt = yield* commitAndPublish(
    store.submitMarks,
    [selected.map((mark) => mark.id), submittedAt, caller.instance, req],
    "review.submitted",
    caller,
    ({ seq, markIds, replayed }) => {
      if (replayed) return null;
      const sent = selected.filter((mark) => markIds.includes(mark.id));
      return {
        seq,
        cardId: commonCardId(sent),
        markId: markIds[0] ?? null,
        markIds,
        marks: sent.map((mark) => ({
          ...markDigest(mark),
          id: mark.id,
          cardId: mark.target.cardId,
          author: mark.author,
        })),
        ...(message === undefined ? {} : { message }),
      };
    },
  );
  return {
    seq: receipt.seq,
    submittedAt: receipt.submittedAt,
    markIds: receipt.markIds,
    count: receipt.markIds.length,
  } satisfies SubmitFeedbackView;
});
