import { Effect } from "effect";
import type { Caller } from "../domain/api.ts";
import { mergeTraceSteps, traceView, type ReadTraceQuery, type SyncTraceRequest } from "../domain/trace.ts";
import { GitBoardStore } from "../ports/git-store.ts";
import { publishEvent, requireScope } from "./feedback.ts";

/** Timeline feed: the newest steps of the board's agent trace, oldest first. */
export const readTrace = Effect.fn(function* (query: ReadTraceQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* GitBoardStore;
  return traceView(yield* store.readTrace(), query);
});

/** Merges synced steps into the board's trace, then tells open Timelines with an ephemeral `trace.updated`. */
export const syncTrace = Effect.fn(function* (req: SyncTraceRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
  const steps = yield* store.updateTrace((current) => mergeTraceSteps(current, req));
  const { seq } = yield* store.snapshot();
  yield* publishEvent("trace.updated", caller, { seq, cardId: null, markId: null });
  return { added: req.steps.length, count: steps.length };
});
