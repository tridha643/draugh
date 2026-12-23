import { Context, type Effect, type Stream } from "effect";
import type { DeskEvent, EventReplay, WebhookRecord, WebhookRegistration } from "../domain/api.ts";
import type { InstanceId } from "../domain/board-ids.ts";
import type { BadRequestError } from "./errors.ts";

export interface EventBusShape {
  readonly publish: (event: DeskEvent, status?: "committed") => Effect.Effect<void>;
  readonly subscribe: (since: number, exclude: InstanceId | null) => Stream.Stream<DeskEvent>;
  readonly replay: (since: number, mode?: "reviews") => Effect.Effect<EventReplay>;
  readonly feedbackCursor: (instance: InstanceId) => Effect.Effect<number>;
  // why: only marks above the returned watermark belong to this drain, even if another runtime advanced first.
  readonly advanceFeedbackCursor: (instance: InstanceId, seq: number) => Effect.Effect<number>;
  readonly registerWebhook: (
    req: WebhookRegistration,
    instance: InstanceId,
  ) => Effect.Effect<WebhookRecord, BadRequestError>;
  readonly deleteWebhook: (id: string, instance: InstanceId) => Effect.Effect<boolean>;
  readonly dropWebhooks: (instance: InstanceId) => Effect.Effect<void>;
}

export class EventBus extends Context.Service<EventBus, EventBusShape>()("draugh/ports/events/EventBus") {}
