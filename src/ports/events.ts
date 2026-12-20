import { Context, type Effect, type Stream } from "effect";
import type { DeskEvent, EventReplay, WebhookRecord, WebhookRegistration } from "../domain/api.ts";
import type { InstanceId } from "../domain/board.ts";
import type { BadRequestError } from "./errors.ts";

/** Seq-ordered event log with SSE fan-out, per-instance feedback cursors, and tailnet HMAC webhooks. */
export interface EventBusShape {
  readonly publish: (event: DeskEvent, status?: "committed") => Effect.Effect<void>;
  /** Backlog after `since`, then live events; skips events authored by `exclude`. */
  readonly subscribe: (since: number, exclude: InstanceId | null) => Stream.Stream<DeskEvent>;
  /** The retained backlog after `since`, returned at once for cursor polling. */
  readonly replay: (since: number, mode?: "reviews") => Effect.Effect<EventReplay>;
  /** Highest mark `feedbackSeq` already piggybacked to `instance` as `userFeedback[]`. */
  readonly feedbackCursor: (instance: InstanceId) => Effect.Effect<number>;
  /** Saves in the background, so a cancelled caller is never left between the moved cursor and its reply. */
  readonly advanceFeedbackCursor: (instance: InstanceId, seq: number) => Effect.Effect<void>;
  /** Rejects destinations outside loopback, the tailnet, and the `DESK_WEBHOOK_ALLOWED_HOSTS` allowlist. */
  readonly registerWebhook: (
    req: WebhookRegistration,
    instance: InstanceId,
  ) => Effect.Effect<WebhookRecord, BadRequestError>;
  readonly deleteWebhook: (id: string, instance: InstanceId) => Effect.Effect<boolean>;
  /** Deletes every webhook this instance registered. */
  readonly dropWebhooks: (instance: InstanceId) => Effect.Effect<void>;
}

export class EventBus extends Context.Service<EventBus, EventBusShape>()("draugh/ports/events/EventBus") {}
