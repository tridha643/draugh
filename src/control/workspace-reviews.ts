import { Effect } from "effect";
import type { InstanceId } from "../domain/board-ids.ts";
import type { BoardRecord, WorkspaceHandlers } from "../domain/workspace.ts";
import type { EventBusShape } from "../ports/events.ts";
import type { ReviewThreads, WorkspaceStoreShape } from "../ports/workspace.ts";
import { nowIso, requireScope } from "./feedback.ts";

type ReviewHandlers = Pick<
  WorkspaceHandlers,
  "connectThread" | "disconnectThread" | "listenForReviews" | "handOverReviews" | "deliverReviews"
>;

export const makeReviewHandlers = (threads: ReviewThreads): ReviewHandlers => ({
  connectThread: (id, url, caller) =>
    Effect.runPromise(Effect.andThen(requireScope(caller, "write"), threads.connect(id, url, caller.instance))),
  disconnectThread: (id, url, caller) =>
    Effect.runPromise(Effect.andThen(requireScope(caller, "write"), threads.disconnect(id, url))),
  listenForReviews: (id, listener) => Effect.runPromise(threads.listen(id, listener)),
  handOverReviews: (id, receiver, seq) => Effect.runPromise(threads.handOver(id, receiver, seq)),
  deliverReviews: () => Effect.runPromise(threads.deliver()),
});

export const dropAgent = Effect.fn(function* (
  storage: WorkspaceStoreShape,
  boards: ReadonlyArray<BoardRecord>,
  open: ReadonlyArray<{ readonly bus: EventBusShape }>,
  instance: InstanceId,
) {
  // why: webhooks live in memory, so a board that isn't open has none.
  for (const { bus } of open) yield* bus.dropWebhooks(instance);
  yield* storage.threads.dropAll(instance);
  const ids = boards.map(({ id }) => id);
  yield* storage.dropReservations(ids, instance);
  const at = yield* nowIso;
  for (const { bus } of open) {
    yield* bus.publish({ seq: 0, type: "reservation.updated", instance, at, cardId: null, markId: null });
  }
});
