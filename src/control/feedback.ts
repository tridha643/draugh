import { Clock, Effect } from "effect";
import type { Caller, DeskEvent } from "../domain/api.ts";
import { markAuthorKind, markFeedbackSeq, type MarkRecord } from "../domain/mark-record.ts";
import type { BoardState, Scope } from "../domain/board.ts";
import type { CardId, MarkId } from "../domain/board-ids.ts";
import { markSummaryView } from "../domain/mark-views.ts";
import { ForbiddenError } from "../ports/errors.ts";
import { EventBus } from "../ports/events.ts";
import { BoardStore, type MutationEvent } from "../ports/board-store.ts";

export const requireScope = (caller: Caller, scope: Scope): Effect.Effect<void, ForbiddenError> =>
  caller.scopes.has(scope)
    ? Effect.void
    : Effect.fail(
        new ForbiddenError({
          message: `Missing "${scope}" scope for ${caller.instance}; ask the human to approve it with that scope.`,
        }),
      );

export const requireHuman = (caller: Caller, action: string): Effect.Effect<void, ForbiddenError> =>
  caller.kind === "human" ? Effect.void : Effect.fail(new ForbiddenError({ message: `Only humans may ${action}.` }));

export const nowIso: Effect.Effect<string> = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

interface EventSubject {
  readonly seq: number;
  readonly cardId: CardId | null;
  readonly markId: MarkId | null;
  readonly marks?: NonNullable<DeskEvent["marks"]>;
  readonly markIds?: ReadonlyArray<MarkId>;
  readonly message?: string;
}

export const publishEvent = Effect.fn(function* (type: DeskEvent["type"], caller: Caller, subject: EventSubject) {
  const bus = yield* EventBus;
  const at = yield* nowIso;
  yield* bus.publish({ type, instance: caller.instance, authorKind: caller.kind, at, ...subject });
});

export const commitAndPublish = <Args extends unknown[], A, E>(
  write: (...args: [...Args, eventOf?: MutationEvent<A>]) => Effect.Effect<A, E>,
  args: NoInfer<Args>,
  type: DeskEvent["type"],
  caller: Caller,
  subject: (value: NoInfer<A>) => EventSubject | null,
) =>
  Effect.gen(function* () {
    const at = yield* nowIso;
    const eventOf = (value: A): DeskEvent | null => {
      const target = subject(value);
      return target && { type, instance: caller.instance, authorKind: caller.kind, at, ...target };
    };
    let recorded: DeskEvent | null | undefined;
    const result = yield* write(...args, (value, nextSeq) => {
      const candidate = eventOf(value);
      recorded = candidate?.seq === nextSeq ? candidate : null;
      return recorded;
    });
    const event = recorded === undefined ? eventOf(result) : recorded;
    if (event) yield* (yield* EventBus).publish(event, "committed");
    return result;
  });

const isFeedback = (mark: MarkRecord, caller: Caller): boolean =>
  markAuthorKind(mark) === "human" &&
  mark.status === "open" &&
  mark.author !== caller.instance &&
  !mark.replies.some((reply) => reply.instance === caller.instance);

export const undeliveredMarks = Effect.fn(function* (board: Pick<BoardState, "marks">, caller: Caller) {
  const cursor = yield* (yield* EventBus).feedbackCursor(caller.instance);
  return board.marks.filter((mark) => markFeedbackSeq(mark) > cursor && isFeedback(mark, caller));
});

export const takeUserFeedback = Effect.fn(function* (board: Pick<BoardState, "marks">, caller: Caller) {
  const candidates = board.marks.filter((mark) => isFeedback(mark, caller));
  if (candidates.length === 0) return [];
  const through = candidates.reduce((seq, mark) => Math.max(seq, markFeedbackSeq(mark)), 0);
  const previous = yield* (yield* EventBus).advanceFeedbackCursor(caller.instance, through);
  return candidates
    .filter((mark) => markFeedbackSeq(mark) > previous)
    .toSorted((a, b) => markFeedbackSeq(a) - markFeedbackSeq(b))
    .map(markSummaryView);
});

export const drainUserFeedback = Effect.fn(function* (caller: Caller) {
  const store = yield* BoardStore;
  return yield* takeUserFeedback({ marks: yield* store.readMarks() }, caller);
});
