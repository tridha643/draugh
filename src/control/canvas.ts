import { Effect } from "effect";
import type {
  AgentPrimitiveInput,
  CanvasDrawRequest,
  Caller,
  ConnectCardsRequest,
  FocusViewportRequest,
  SetCanvasRequest,
} from "../domain/api.ts";
import { agentColorOf, type AgentPrimitive, type BoardState, type CardId } from "../domain/board.ts";
import type { CanvasView, EdgesView, FocusView } from "../domain/views.ts";
import { BadRequestError, NotFoundError } from "../ports/errors.ts";
import { EventBus } from "../ports/events.ts";
import { GitBoardStore } from "../ports/git-store.ts";
import { drainUserFeedback, nowIso, publishEvent, requireHuman, requireScope } from "./feedback.ts";

const requireCard = (board: BoardState, id: CardId): Effect.Effect<void, NotFoundError> =>
  board.cards.some((card) => card.id === id)
    ? Effect.void
    : Effect.fail(new NotFoundError({ message: `card ${id} not found` }));

/** Adds, restyles, or removes the `from -> to` lineage edge; both cards must exist and differ. */
export const connectCards = Effect.fn(function* (req: typeof ConnectCardsRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  if (req.from === req.to) {
    return yield* new BadRequestError({
      message: "a card cannot connect to itself",
      issues: [{ path: "to", message: "must differ from from" }],
    });
  }
  const store = yield* GitBoardStore;
  const board = yield* store.snapshot();
  yield* requireCard(board, req.from);
  yield* requireCard(board, req.to);
  const { action, ...edge } = req;
  const { edges, seq } = yield* store.setEdge(edge, action !== "disconnect", caller.instance);
  if (seq !== board.seq) yield* publishEvent("card.placed", caller, { seq, cardId: req.to, markId: null });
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
  const store = yield* GitBoardStore;
  const board = yield* store.snapshot();
  const primitives = nextPrimitives(board.agentPrimitives, req, caller);
  const seq = yield* store.setAgentPrimitives(primitives, caller.instance);
  yield* publishEvent("canvas.updated", caller, { seq, cardId: null, markId: null });
  const view: CanvasView = { primitives, seq, userFeedback: yield* drainUserFeedback(caller) };
  return view;
});

/** Human-only: the web UI's pen, shapes, arrows, text, and grouping frames, committed and broadcast as `canvas.updated`. */
export const setHumanCanvas = Effect.fn(function* (req: typeof SetCanvasRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "edit the human canvas");
  const store = yield* GitBoardStore;
  const seq = yield* store.setHumanCanvas(req.ink, req.frames, caller.instance);
  yield* publishEvent("canvas.updated", caller, { seq, cardId: null, markId: null });
  return { seq };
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
  const store = yield* GitBoardStore;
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
