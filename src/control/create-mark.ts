import { Effect } from "effect";
import type { Caller, CreateMarkRequest } from "../domain/api.ts";
import type { LineRange, MarkTarget, MarkTargetRef } from "../domain/mark-record.ts";
import { parseCardId } from "../domain/board-ids.ts";
import type { BoardSummary } from "../domain/board.ts";
import type { Point } from "../domain/geo.ts";
import { placeBeside, placementObstacles, refBounds } from "../domain/placement.ts";
import { NOTE_BOX } from "../domain/board-values.ts";
import { markSummaryView } from "../domain/mark-views.ts";
import { BadRequestError, ForbiddenError, NotFoundError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { commitAndPublish, nowIso, requireScope } from "./feedback.ts";
import { requireTargetRef, requireMarkText, cardStateOf, markEvent } from "./mark-checks.ts";

const requireLineRange = (range: LineRange | undefined): Effect.Effect<void, BadRequestError> =>
  range === undefined || range.end >= range.start
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `lineRange ends at line ${range.end}, before it starts at line ${range.start}.`,
          issues: [{ path: "lineRange.end", message: `must be at least ${range.start}` }],
        }),
      );

type CreateRequest = typeof CreateMarkRequest.Type;

const requireNoAgentInk = (req: CreateRequest, caller: Caller): Effect.Effect<void, ForbiddenError> =>
  caller.kind === "agent" && (req.strokes ?? []).length + (req.shapes ?? []).length > 0
    ? Effect.fail(
        new ForbiddenError({
          message: "Only humans draw mark strokes and shapes; agents post notes and draw with mutate_canvas.",
        }),
      )
    : Effect.void;

const pinnedTarget = Effect.fn(function* (ref: MarkTargetRef, element: MarkTarget["element"], board: BoardSummary) {
  const box = refBounds(board, ref);
  if (box === null) return yield* new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` });
  const target: MarkTarget = {
    cardId: ref.kind === "card" ? parseCardId(ref.id) : null,
    ...box,
    ...(element === undefined ? {} : { element }),
    ref,
  };
  return target;
});

const resolveTarget = Effect.fn(function* ({ target, anchor }: CreateRequest, board: BoardSummary) {
  if (target !== undefined && "cardId" in target) {
    yield* requireTargetRef(target, board);
    return target;
  }
  if (target !== undefined) return yield* pinnedTarget(target.ref, target.element, board);
  if (anchor === undefined) {
    return yield* new BadRequestError({
      message: "pass target (a {ref} pin or a full box) or anchor (a floor position)",
      issues: [{ path: "target", message: "target or anchor is required" }],
    });
  }
  const floor: MarkTarget = { cardId: null, ...anchor, w: 0, h: 0 };
  return floor;
});

const resolveAnchor = (target: MarkTarget, req: CreateRequest, board: BoardSummary): Point => {
  if (req.anchor !== undefined) return req.anchor;
  const { box } = placeBeside(target, req.noteSize ?? NOTE_BOX, placementObstacles(board));
  return { x: box.x, y: box.y };
};

export const createMark = Effect.fn(function* (req: CreateRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  yield* requireNoAgentInk(req, caller);
  yield* requireMarkText(req.text);
  yield* requireLineRange(req.lineRange);
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  // why: a retry can arrive after its target was deleted and the saved mark detached.
  if (req.idempotencyKey !== undefined) {
    const prior = board.marks.find((m) => m.author === caller.instance && m.idempotencyKey === req.idempotencyKey);
    if (prior) return markSummaryView(prior);
  }
  const target = yield* resolveTarget(req, board);
  const anchor = resolveAnchor(target, req, board);
  const createdAt = yield* nowIso;
  const state = yield* cardStateOf(target, board, req.view);
  const saved = yield* commitAndPublish(
    store.createMark,
    [
      {
        ...req,
        author: caller.instance,
        authorKind: caller.kind,
        status: "open",
        target,
        ...state,
        anchor,
        strokes: req.strokes ?? [],
        shapes: req.shapes ?? [],
        replies: [],
        createdAt,
        resolvedAt: null,
      },
    ],
    "mark.created",
    caller,
    ({ mark, replayed }) => (replayed ? null : markEvent(mark)),
  );
  return markSummaryView(saved.mark);
});
