import { Effect } from "effect";
import type { WorkspaceHandlers } from "../domain/workspace.ts";
import type { ReviewThreads } from "../ports/workspace.ts";
import { requireScope } from "./feedback.ts";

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
