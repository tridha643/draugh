import { Duration, Effect, Stream } from "effect";
import type { Caller, SubmitFeedbackRequest } from "../domain/api.ts";
import type { MarkRecord } from "../domain/mark-record.ts";
import { markDigest } from "../domain/events.ts";
import type { SubmitFeedbackView } from "../domain/mark-views.ts";
import { isPendingReviewMark } from "../ports/review.ts";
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

const commonCardId = (marks: ReadonlyArray<MarkRecord>) => {
  const cards = new Set(marks.map((mark) => mark.target.cardId));
  return cards.size === 1 ? (marks[0]?.target.cardId ?? null) : null;
};

export const submitFeedback = Effect.fn(function* (req: SubmitFeedbackRequest, caller: Caller) {
  yield* requireHuman(caller, "submit feedback");
  const store = yield* BoardStore;
  const picked = req.markIds ?? (yield* store.readMarks()).filter(isPendingReviewMark).map((mark) => mark.id);
  const trimmed = req.message?.trim();
  const message = trimmed === "" ? undefined : trimmed;
  const submittedAt = yield* nowIso;
  const receipt = yield* commitAndPublish(
    store.submitMarks,
    [picked, submittedAt, caller.instance, req],
    "review.submitted",
    caller,
    (submission) => {
      if (submission.replayed) return null;
      const { seq, markIds, marks: sent } = submission;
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
