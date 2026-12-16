import { Effect } from "effect";
import type {
  AgentPrimitiveInput,
  CanvasDrawRequest,
  Caller,
  ConnectCardsRequest,
  FocusViewportRequest,
  MutateCanvasRequest,
  ReadAnnotationsQuery,
  SetCanvasRequest,
} from "../domain/api.ts";
import {
  agentColorOf,
  validateTreeEdgeAdditions,
  type AgentPrimitive,
  type BoardState,
  type CardId,
} from "../domain/board.ts";
import { arrangeCanvas, validateParents } from "./canvas-structure.ts";
import { growLabel } from "../domain/text-fonts.ts";
import { followBindings } from "../domain/canvas.ts";
import { MAX_CANVAS_FRAMES, MAX_CANVAS_SHAPES } from "../domain/limits.ts";
import {
  annotationsView,
  type CanvasMutationView,
  type CanvasView,
  type EdgesView,
  type FocusView,
} from "../domain/views.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";
import { EventBus } from "../ports/events.ts";
import { BoardStore } from "../ports/board-store.ts";
import { editFrames, editShapes } from "./canvas-edit.ts";
import { drainUserFeedback, nowIso, commitAndPublish, requireHuman, requireScope } from "./feedback.ts";

const requireCard = (board: BoardState, id: CardId): Effect.Effect<void, NotFoundError> =>
  board.cards.some((card) => card.id === id)
    ? Effect.void
    : Effect.fail(new NotFoundError({ message: `card ${id} not found` }));

/** Adds, restyles, or removes the `from -> to` tree lineage edge; both cards must exist and keep the board a forest. */
export const connectCards = Effect.fn(function* (req: typeof ConnectCardsRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  if (req.from === req.to) {
    return yield* new BadRequestError({
      message: "a card cannot connect to itself",
      issues: [{ path: "to", message: "must differ from from" }],
    });
  }
  const store = yield* BoardStore;
  const board = yield* store.snapshot();
  yield* requireCard(board, req.from);
  yield* requireCard(board, req.to);
  const { action, ...edge } = req;
  if (action !== "disconnect") {
    const violation = validateTreeEdgeAdditions(board.edges, [edge]);
    if (violation !== null) {
      return yield* new BadRequestError({ message: violation.message, issues: [violation.issue] });
    }
  }
  const { edges, seq } = yield* commitAndPublish(
    store.setEdge,
    [edge, action !== "disconnect", caller.instance],
    "card.placed",
    caller,
    (r) => (r.seq !== board.seq ? { seq: r.seq, cardId: req.to, markId: null } : null),
  );
  const view: EdgesView = { edges, seq, userFeedback: yield* drainUserFeedback(caller) };
  return view;
});

const toPrimitive = (input: AgentPrimitiveInput, id: string, caller: Caller): AgentPrimitive => {
  const { color, ...rest } = input;
  return { ...rest, id, color: agentColorOf(color), author: caller.instance };
};

/** Upserts by id; inputs without one get `p<n>` past the current count. */
const addPrimitives = (
  current: ReadonlyArray<AgentPrimitive>,
  inputs: ReadonlyArray<AgentPrimitiveInput>,
  caller: Caller,
): ReadonlyArray<AgentPrimitive> => {
  const added = inputs.map((input, i) => toPrimitive(input, input.id ?? `p${current.length + i + 1}`, caller));
  const ids = new Set(added.map((p) => p.id));
  return [...current.filter((p) => !ids.has(p.id)), ...added];
};

const clearPrimitives = (
  current: ReadonlyArray<AgentPrimitive>,
  ids: ReadonlyArray<string> | undefined,
): ReadonlyArray<AgentPrimitive> => {
  if (ids === undefined) return [];
  const drop = new Set(ids);
  return current.filter((p) => !drop.has(p.id));
};

const nextPrimitives = (current: ReadonlyArray<AgentPrimitive>, req: typeof CanvasDrawRequest.Type, caller: Caller) =>
  req.action === "clear" ? clearPrimitives(current, req.ids) : addPrimitives(current, req.primitives ?? [], caller);

/** Agent frames, shapes, arrows, and labels in cobalt, committed with the board and broadcast as `canvas.updated`. */
export const drawCanvas = Effect.fn(function* (req: typeof CanvasDrawRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* BoardStore;
  const board = yield* store.snapshot();
  const primitives = nextPrimitives(board.agentPrimitives, req, caller);
  const seq = yield* commitAndPublish(
    store.setAgentPrimitives,
    [primitives, caller.instance],
    "canvas.updated",
    caller,
    (seq) => ({ seq, cardId: null, markId: null }),
  );
  const view: CanvasView = { primitives, seq, userFeedback: yield* drainUserFeedback(caller) };
  return view;
});

/** Human-only: the web UI's pen, shapes, arrows, text, and grouping frames, committed and broadcast as `canvas.updated`. */
export const setHumanCanvas = Effect.fn(function* (req: typeof SetCanvasRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "edit the human canvas");
  const store = yield* BoardStore;
  yield* validateParents(req.frames, req.ink);
  const seq = yield* commitAndPublish(
    store.setHumanCanvas,
    [req.ink, req.frames, caller.instance],
    "canvas.updated",
    caller,
    (seq) => ({ seq, cardId: null, markId: null }),
  );
  return { seq };
});

const requireWithin = (count: number, max: number, noun: string): Effect.Effect<void, BadRequestError> =>
  count <= max
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `a board holds at most ${max} canvas ${noun}`,
          issues: [{ path: noun, message: `${count} exceeds ${max}` }],
        }),
      );

/**
 * One atomic edit of the human canvas by any `write` caller: frames, then shapes, then every bound arrow endpoint
 * re-snapped to its target's port. Committed with the board and broadcast as `canvas.updated`.
 */
export const mutateCanvas = Effect.fn(function* (req: MutateCanvasRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* BoardStore;
  const board = yield* store.snapshot();
  const nextFrames = yield* editFrames(board.canvasFrames, req);
  const shapes = yield* editShapes(board.canvasShapes, req, caller);
  yield* requireWithin(shapes.length, MAX_CANVAS_SHAPES, "shapes");
  yield* requireWithin(nextFrames.length, MAX_CANVAS_FRAMES, "frames");
  const { frames, ink: arranged } = yield* arrangeCanvas(board, nextFrames, shapes, req);
  const sized = arranged.map((s) => ("x1" in s && s.kind !== "line" && s.kind !== "arrow" ? growLabel(s) : s));
  const ink = followBindings({ cards: board.cards, frames, ink: sized });
  const seq = yield* commitAndPublish(
    store.setHumanCanvas,
    [ink, frames, caller.instance],
    "canvas.updated",
    caller,
    (seq) => ({ seq, cardId: null, markId: null }),
  );
  const view: CanvasMutationView = { ink, frames, seq, userFeedback: yield* drainUserFeedback(caller) };
  return view;
});

/** Every mark, edge, canvas shape, frame, and agent primitive on the board, optionally around one card. */
export const readAnnotations = Effect.fn(function* (query: typeof ReadAnnotationsQuery.Type, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  return annotationsView(yield* store.snapshot(), query);
});

/** Ephemeral camera hint: fanned out to live browsers, never logged or counted in `seq`. */
export const focusViewport = Effect.fn(function* (req: typeof FocusViewportRequest.Type, caller: Caller) {
  yield* requireScope(caller, "read");
  const cardId = req.cardId ?? null;
  const bounds = req.bounds ?? null;
  if (cardId === null && bounds === null) {
    return yield* new BadRequestError({
      message: "pass cardId or bounds",
      issues: [{ path: "cardId", message: "cardId or bounds is required" }],
    });
  }
  const store = yield* BoardStore;
  const board = yield* store.snapshot();
  if (cardId !== null) yield* requireCard(board, cardId);
  const bus = yield* EventBus;
  const at = yield* nowIso;
  yield* bus.publish({
    seq: board.seq,
    type: "viewport.focus",
    instance: caller.instance,
    at,
    cardId,
    markId: null,
    focus: { cardId, bounds },
  });
  const view: FocusView = { focused: true, cardId, bounds };
  return view;
});
