import { Context, type Effect, type Stream } from "effect";
import type { DeskEvent, RegisterWebhookRequest, WebhookRecord } from "../domain/api.ts";
import type { InstanceId } from "../domain/board.ts";
import type { BadRequestError } from "./errors.ts";

/** Seq-ordered event log with SSE fan-out, per-instance feedback cursors, and tailnet HMAC webhooks. */
export interface EventBusShape {
  readonly publish: (event: DeskEvent) => Effect.Effect<void>;
  /** Backlog after `since`, then live events; skips events authored by `exclude`. */
  readonly subscribe: (since: number, exclude: InstanceId | null) => Stream.Stream<DeskEvent>;
  /** Highest mark `seq` already piggybacked to `instance` as `userFeedback[]`. */
  readonly feedbackCursor: (instance: InstanceId) => Effect.Effect<number>;
  readonly advanceFeedbackCursor: (instance: InstanceId, seq: number) => Effect.Effect<void>;
  /** Rejects destinations outside loopback and the tailnet. */
  readonly registerWebhook: (
    req: RegisterWebhookRequest,
    instance: InstanceId,
  ) => Effect.Effect<WebhookRecord, BadRequestError>;
  readonly deleteWebhook: (id: string, instance: InstanceId) => Effect.Effect<boolean>;
}

export class EventBus extends Context.Service<EventBus, EventBusShape>()("draugh/ports/events/EventBus") {}
