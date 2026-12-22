import { Effect, PubSub, Stream, Struct } from "effect";
import type { DeskEvent } from "../domain/api.ts";
import type { BoardId } from "../domain/workspace.ts";
import type { EventBusShape } from "../ports/events.ts";
import { nowIso } from "./feedback.ts";

const SIGNAL_EVENTS: ReadonlySet<DeskEvent["type"]> = new Set([
  "card.written",
  "card.deleted",
  "mark.created",
  "mark.resolved",
  "review.submitted",
  "board.restored",
]);

type WorkspaceSignal = Pick<DeskEvent, "instance" | "authorKind" | "boardId" | "marksOnly">;

const workspaceEvent = (signal: WorkspaceSignal, at: string): DeskEvent => ({
  ...signal,
  seq: 0,
  type: "workspace.updated",
  at,
  cardId: null,
  markId: null,
});

export const publishSignal = (signals: PubSub.PubSub<DeskEvent>, signal: WorkspaceSignal): Effect.Effect<void> =>
  Effect.flatMap(nowIso, (at) => PubSub.publish(signals, workspaceEvent(signal, at))).pipe(Effect.asVoid);

export type BoardEventTap = (event: DeskEvent, boardId: BoardId) => void;

export const tapEvent = (tap: BoardEventTap | undefined, event: DeskEvent, boardId: BoardId): Effect.Effect<void> =>
  tap === undefined ? Effect.void : Effect.ignore(Effect.try(() => tap(event, boardId)));

export const linkBus = (
  bus: EventBusShape,
  signals: PubSub.PubSub<DeskEvent>,
  boardId: BoardId,
  tap: (event: DeskEvent) => Effect.Effect<void>,
): EventBusShape => ({
  ...bus,
  publish: (event, status) =>
    Effect.andThen(
      Effect.tap(bus.publish(event, status), () => tap(event)),
      SIGNAL_EVENTS.has(event.type)
        ? publishSignal(signals, {
            ...Struct.pick(event, ["instance", "authorKind"]),
            boardId,
            marksOnly: event.type.startsWith("mark.") || event.type === "review.submitted",
          })
        : Effect.void,
    ),
  subscribe: (since, exclude) =>
    Stream.merge(bus.subscribe(since, exclude), Stream.fromPubSub(signals), { haltStrategy: "left" }),
});
