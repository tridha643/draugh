import { isObj } from "../loose";
import type { Reservation } from "../reservations";
import { optionalString, readString, toArray } from "./wireFields";

function toReservation(value: unknown): Reservation[] {
  if (!isObj(value) || !isObj(value.target) || typeof value.target.id !== "string") return [];
  return [{
    target: { kind: value.target.kind === "frame" ? "frame" : "card", id: value.target.id },
    instance: readString(value.instance, "An agent"),
    expiresAt: readString(value.expiresAt, ""),
    note: optionalString(value.note),
    wantedBy: optionalString(value.wantedBy),
  }];
}

export function toReservations(output: unknown): readonly Reservation[] | null {
  return isObj(output) ? toArray(output.reservations).flatMap(toReservation) : null;
}
