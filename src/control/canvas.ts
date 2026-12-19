import { Effect } from "effect";
import type {
  AgentPrimitiveInput,
  CanvasChanges,
  CanvasDrawRequest,
  Caller,
  ConnectCardsRequest,
  FocusViewportRequest,
  MutateCanvasRequest,
  ReadAnnotationsQuery,
  SetCanvasRequest,
} from "../domain/api.ts";
import { agentColorOf, type AgentPrimitive, type BoardState, type CardId } from "../domain/board.ts";
import { arrangeCanvas, freeOrphan, validateParents } from "./canvas-structure.ts";
import type { Scene } from "../domain/placement.ts";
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
import { BoardStore, type CanvasEdit } from "../ports/board-store.ts";
import { changeItems, editFrames, editShapes, withIds } from "./canvas-edit.ts";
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
  const { action, ...edge } = req;
  const { edges, seq } = yield* commitAndPublish(
    store.setEdge,
    [edge, action !== "disconnect", caller.instance],
    "card.placed",
    caller,
    (r) => (r.changed ? { seq: r.seq, cardId: req.to, markId: null } : null),
  );
  const view: EdgesView = { edges, seq, userFeedback: yield* drainUserFeedback(caller) };
  return view;
});

/** Commits `change` to the latest canvas and broadcasts it as `canvas.updated`. */
export const commitCanvas = Effect.fn(function* <A extends CanvasEdit>(
  change: (latest: Scene) => Effect.Effect<A, BadRequestError | NotFoundError>,
  message: string,
  caller: Caller,
) {
  const store = yield* BoardStore;
  return yield* commitAndPublish(
    store.updateCanvas<A>,
    [change, message, caller.instance],
    "canvas.updated",
    caller,
    ({ seq }) => ({ seq, cardId: null, markId: null }),
  );
});

const toPrimitive = (input: AgentPrimitiveInput, id: string, caller: Caller): AgentPrimitive => {
  const { color, ...rest } = input;
  return { ...rest, id, color: agentColorOf(color), author: caller.instance };
};

/** Upserts by id; inputs without one get the next free `p<n>`. */
const addPrimitives = (
  current: ReadonlyArray<AgentPrimitive>,
  inputs: ReadonlyArray<AgentPrimitiveInput>,
  caller: Caller,
): ReadonlyArray<AgentPrimitive> => {
  const added = withIds(inputs, current, "p").map(({ input, id }) => toPrimitive(input, id, caller));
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

/** Agent frames, shapes, arrows, and labels in cobalt. */
export const drawCanvas = Effect.fn(function* (req: typeof CanvasDrawRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const { agentPrimitives: primitives, seq } = yield* commitCanvas(
    (latest) => Effect.succeed({ agentPrimitives: nextPrimitives(latest.agentPrimitives, req, caller) }),
    "canvas draw",
    caller,
  );
  const view: CanvasView = { primitives, seq, userFeedback: yield* drainUserFeedback(caller) };
  return view;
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

/** The browser's changes on top of `latest`. An item whose parent frame someone deleted meanwhile is freed. */
const applyChanges = Effect.fn(function* (latest: Scene, req: CanvasChanges) {
  const canvasFrames = changeItems(latest.canvasFrames, req.upsertFrames, req.deleteFrameIds, req.order);
  const kept = new Set(canvasFrames.map((f) => f.id));
  const edit = {
    canvasFrames: canvasFrames.map((f) => freeOrphan(f, kept)),
    canvasShapes: changeItems(latest.canvasShapes, req.upsertShapes, req.deleteShapeIds, req.order).map((s) =>
      freeOrphan(s, kept),
    ),
  };
  yield* validateParents(edit.canvasFrames, edit.canvasShapes);
  yield* requireWithin(edit.canvasShapes.length, MAX_CANVAS_SHAPES, "shapes");
  yield* requireWithin(edit.canvasFrames.length, MAX_CANVAS_FRAMES, "frames");
  return edit;
});

/** Human-only: the web UI's pen, shapes, arrows, text, and grouping frames, committed and broadcast as `canvas.updated`. */
export const setHumanCanvas = Effect.fn(function* (req: typeof SetCanvasRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "edit the human canvas");
  if ("upsertShapes" in req) {
    const { seq } = yield* commitCanvas((latest) => applyChanges(latest, req), "canvas", caller);
    return { seq };
  }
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

/** `req` applied to `board`: frames, then shapes, then every bound arrow endpoint re-snapped to its target's port. */
export const editCanvas = Effect.fn(function* (board: Scene, req: MutateCanvasRequest, caller: Caller) {
  const nextFrames = yield* editFrames(board.canvasFrames, req);
  const shapes = yield* editShapes(board.canvasShapes, req, caller);
  yield* requireWithin(shapes.length, MAX_CANVAS_SHAPES, "shapes");
  yield* requireWithin(nextFrames.length, MAX_CANVAS_FRAMES, "frames");
  const { frames, ink: arranged } = yield* arrangeCanvas(board, nextFrames, shapes, req);
  const sized = arranged.map((s) => ("x1" in s && s.kind !== "line" && s.kind !== "arrow" ? growLabel(s) : s));
  return { canvasShapes: followBindings({ cards: board.cards, frames, ink: sized }), canvasFrames: frames };
});

/** One atomic edit of the human canvas by any `write` caller. */
export const mutateCanvas = Effect.fn(function* (req: MutateCanvasRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const {
    canvasShapes: ink,
    canvasFrames: frames,
    seq,
  } = yield* commitCanvas((latest) => editCanvas(latest, req, caller), "canvas", caller);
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
