import { Effect } from "effect";
import type { Caller } from "../domain/api.ts";
import { decodeIndexCursor } from "../domain/projection.ts";
import { mergeTraceSteps, traceView, type ReadTraceQuery, type SyncTraceRequest } from "../domain/trace.ts";
import { BadRequestError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { publishEvent, requireScope } from "./feedback.ts";

/** Timeline feed: the newest steps of the board's agent trace, oldest first. */
export const readTrace = Effect.fn(function* (query: ReadTraceQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  if (query.cursor !== undefined && query.cursor !== "" && decodeIndexCursor(query.cursor) === null) {
    return yield* new BadRequestError({
      message: "invalid pagination cursor",
      issues: [{ path: "cursor", message: "invalid cursor token" }],
    });
  }
  const store = yield* BoardStore;
  return traceView(yield* store.readTrace(), query);
});

/** Merges synced steps into the board's trace, then tells open Timelines with an ephemeral `trace.updated`. */
export const syncTrace = Effect.fn(function* (req: SyncTraceRequest, caller: Caller) {
  yield* requireScope(caller, req.source === undefined ? "write" : "edit");
  const store = yield* BoardStore;
  const steps = yield* store.updateTrace((current) => mergeTraceSteps(current, req));
  const { seq } = yield* readBoardMeta(store);
  yield* publishEvent("trace.updated", caller, { seq, cardId: null, markId: null });
  return { added: req.steps.length, count: steps.length };
});
