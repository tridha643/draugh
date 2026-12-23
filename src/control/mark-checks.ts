import { Effect } from "effect";
import { markAuthorKind, type MarkRecord, type MarkTarget } from "../domain/mark-record.ts";
import type { BoardSummary } from "../domain/board.ts";
import { MAX_MARK_TEXT } from "../domain/limits.ts";
import { sceneHasTarget } from "../domain/mark-targets.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { shownState } from "./shown-view.ts";

export const requireMarkText = (text: string): Effect.Effect<void, BadRequestError> =>
  text.length <= MAX_MARK_TEXT
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `Mark text is ${text.length} chars; the limit is ${MAX_MARK_TEXT}.`,
          issues: [{ path: "text", message: `at most ${MAX_MARK_TEXT} chars` }],
        }),
      );

export const requireTargetRef = Effect.fn(function* ({ ref, cardId }: MarkTarget) {
  if (ref === undefined) return;
  const expected = ref.kind === "card" ? ref.id : null;
  if (cardId !== expected) {
    return yield* new BadRequestError({
      message: `target.cardId must be ${JSON.stringify(expected)} for a ${ref.kind} ref.`,
      issues: [{ path: "target.cardId", message: `expected ${JSON.stringify(expected)}` }],
    });
  }
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  if (!sceneHasTarget(board, ref)) {
    return yield* new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` });
  }
  return board;
});

export const cardStateOf = Effect.fn(function* (
  { cardId, element }: MarkTarget,
  board?: BoardSummary,
  shown?: MarkRecord["view"],
) {
  const none: Pick<MarkRecord, "cardRev" | "view"> = {};
  const { cards } = board ?? (yield* readBoardMeta(yield* BoardStore));
  const card = cards.find((item) => item.id === cardId);
  return card === undefined ? none : yield* shownState(card, element?.view, shown);
});

export const markEvent = (saved: MarkRecord) => ({
  seq: saved.seq,
  cardId: saved.target.cardId,
  markId: saved.id,
  markAuthorKind: markAuthorKind(saved),
});
