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
import { requireTargetRef, requireMarkText, cardRevOf, markEvent } from "./mark-checks.ts";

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
type TargetInput = NonNullable<CreateRequest["target"]>;

const requireNoAgentInk = (req: CreateRequest, caller: Caller): Effect.Effect<void, ForbiddenError> =>
  caller.kind === "agent" && (req.strokes ?? []).length + (req.shapes ?? []).length > 0
    ? Effect.fail(
        new ForbiddenError({
          message: "Only humans draw mark strokes and shapes; agents post notes and draw with mutate_canvas.",
        }),
      )
    : Effect.void;

const pinnedTarget = Effect.fn(function* (ref: MarkTargetRef, element: MarkTarget["element"]) {
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const box = refBounds(board, ref);
  if (box === null) return yield* new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` });
  const target: MarkTarget = {
    cardId: ref.kind === "card" ? parseCardId(ref.id) : null,
    ...box,
    ...(element === undefined ? {} : { element }),
    ref,
  };
  return { target, board };
});

const resolveTarget = Effect.fn(function* (target: TargetInput | undefined, anchor: Point | undefined) {
  if (target !== undefined && "cardId" in target) {
    return { target, board: yield* requireTargetRef(target) };
  }
  if (target !== undefined) return yield* pinnedTarget(target.ref, target.element);
  if (anchor === undefined) {
    return yield* new BadRequestError({
      message: "pass target (a {ref} pin or a full box) or anchor (a floor position)",
      issues: [{ path: "target", message: "target or anchor is required" }],
    });
  }
  const floor: MarkTarget = { cardId: null, ...anchor, w: 0, h: 0 };
  return { target: floor, board: undefined };
});

const resolveAnchor = Effect.fn(function* (target: MarkTarget, req: CreateRequest, board: BoardSummary | undefined) {
  if (req.anchor !== undefined) return req.anchor;
  const store = yield* BoardStore;
  const { box } = placeBeside(
    target,
    req.noteSize ?? NOTE_BOX,
    placementObstacles(board ?? (yield* readBoardMeta(store))),
  );
  const anchor: Point = { x: box.x, y: box.y };
  return anchor;
});

export const createMark = Effect.fn(function* (req: CreateRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  yield* requireNoAgentInk(req, caller);
  yield* requireMarkText(req.text);
  yield* requireLineRange(req.lineRange);
  const { target, board } = yield* resolveTarget(req.target, req.anchor);
  const anchor = yield* resolveAnchor(target, req, board);
  const store = yield* BoardStore;
  const createdAt = yield* nowIso;
  const cardRev = yield* cardRevOf(target, board);
  const saved = yield* commitAndPublish(
    store.createMark,
    [
      {
        ...req,
        author: caller.instance,
        authorKind: caller.kind,
        status: "open",
        target,
        ...(cardRev === undefined ? {} : { cardRev }),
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
