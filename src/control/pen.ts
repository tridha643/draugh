import { Effect } from "effect";
import type { Caller, ExplainWithPenRequest } from "../domain/api.ts";
import type { PenView } from "../domain/views.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { EventBus } from "../ports/events.ts";
import { requireCard } from "./canvas.ts";
import { nowIso, requireScope } from "./feedback.ts";
export const explainWithPen = Effect.fn(function* ({ steps }: typeof ExplainWithPenRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const board = yield* readBoardMeta(yield* BoardStore);
  for (const { cardId } of steps) yield* requireCard(board, cardId);
  const bus = yield* EventBus;
  const at = yield* nowIso;
  yield* bus.publish({
    seq: board.seq,
    type: "pen.explain",
    instance: caller.instance,
    at,
    cardId: null,
    markId: null,
    steps,
  });
  const view: PenView = { sent: steps.length };
  return view;
});
