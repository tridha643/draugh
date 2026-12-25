import { Schema } from "effect";
import { CardId, InstanceId } from "./board-ids.ts";
import { ShapeId } from "./canvas-shapes.ts";
import { cappedString } from "./mark-record.ts";
import { type Hold, RESERVE_ACTIONS } from "./reservation-hold.ts";

export const DEFAULT_RESERVATION_MINUTES = 10;
const MAX_RESERVATION_MINUTES = 60;

export const ReservationTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("card"), id: CardId }),
  Schema.Struct({ kind: Schema.Literal("frame"), id: ShapeId }),
]);
export type ReservationTarget = typeof ReservationTarget.Type;

export const ReserveRequest = Schema.Struct({
  action: Schema.Literals(RESERVE_ACTIONS),
  target: ReservationTarget,
  minutes: Schema.optionalKey(
    Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_RESERVATION_MINUTES }))),
  ),
  note: Schema.optionalKey(cappedString(120)),
  holder: Schema.optionalKey(Schema.Struct({ instance: InstanceId, since: Schema.String })),
});
export type ReserveRequest = typeof ReserveRequest.Type;

export interface Reservation extends Hold {
  readonly target: ReservationTarget;
}

export interface ReserveView {
  readonly held: boolean;
  readonly reservation: Reservation | null;
}

export interface ReservationsView {
  readonly reservations: ReadonlyArray<Reservation>;
}
