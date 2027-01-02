import { Duration, Effect, type Semaphore, Stream } from "effect";
import type { Caller, SubmitFeedbackRequest } from "../domain/api.ts";
import { completeSheet, uniqueHexBoard, type HexEvidence, type HexRequest } from "../domain/hex.ts";
import type { BoardId, WorkspaceRegistry } from "../domain/workspace.ts";
import { BadRequestError, ConflictError, type InternalError, type NotFoundError } from "../ports/errors.ts";
import { decodeBase64 } from "../domain/assets.ts";
import { uploadAsset, type AssetPolicy } from "./assets.ts";
import type { BoardPorts } from "../ports/workspace.ts";
import { reviewMarks } from "../domain/events.ts";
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

export const submitFeedback = Effect.fn(function* (
  req: SubmitFeedbackRequest & { readonly hex?: HexEvidence },
  caller: Caller,
) {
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
        markId: markIds[0] ?? null,
        markIds,
        ...reviewMarks(sent),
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

interface HexDestination {
  readonly readRegistry: () => WorkspaceRegistry;
  readonly ensureOpen: (id: BoardId) => Effect.Effect<BoardPorts, NotFoundError | InternalError>;
  readonly assetPolicy: AssetPolicy;
  readonly lock: Semaphore.Semaphore;
}

export const submitHex = Effect.fn(function* (
  { readRegistry, ensureOpen, assetPolicy, lock }: HexDestination,
  id: BoardId,
  req: HexRequest,
  caller: Caller,
) {
  yield* requireHuman(caller, "submit Hex feedback");
  const bytes = decodeBase64(req.dataBase64);
  if (!bytes || !completeSheet(bytes, req.contentType))
    return yield* new BadRequestError({ message: "invalid Hex contact sheet", issues: [] });
  const checkBoard = Effect.suspend(() => {
    const board = uniqueHexBoard(readRegistry().boards, id);
    if (board?.name !== req.boardName || (board.generation ?? null) !== req.generation)
      return Effect.fail(new ConflictError({ message: "Hex Board changed or ambiguous", currentBaseVersion: null }));
    return Effect.void;
  });
  yield* checkBoard;
  const asset = yield* uploadAsset({ bytes, contentType: req.contentType }, caller, assetPolicy);
  // why: eviction may open other Boards, so lock the destination only after uploading and recheck it.
  return yield* lock.withPermits(1)(
    Effect.gen(function* () {
      yield* checkBoard;
      const open = yield* ensureOpen(id);
      return yield* submitFeedback(
        {
          idempotencyKey: req.id,
          message: req.transcript,
          markIds: [],
          hex: { url: asset.url, notes: req.notes },
        },
        caller,
      ).pipe(Effect.provideService(BoardStore, open.store), Effect.provideService(EventBus, open.bus));
    }),
  );
});
