import { Clock, Effect } from "effect";
import type { Caller } from "../domain/api.ts";
import { nextHold } from "../domain/reservation-hold.ts";
import {
  DEFAULT_RESERVATION_MINUTES,
  type ReservationsView,
  type ReserveRequest,
  type ReserveView,
} from "../domain/reservations.ts";
import { AuthStore } from "../ports/auth.ts";
import { BoardStore } from "../ports/board-store.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "../ports/errors.ts";
import { nowIso, publishEvent, requireScope } from "./feedback.ts";

export const readReservations = Effect.fn(function* (caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  return { reservations: yield* store.readReservations(yield* nowIso) } satisfies ReservationsView;
});

const refusalOf = ({ action }: ReserveRequest, { instance, kind }: Caller, name: string) => {
  if (kind === "human") {
    const message = `Send holder {instance, since} from GET /v1/reservations to release ${name}. It may have a new holder.`;
    return new ConflictError({ message, currentBaseVersion: null });
  }
  if (action === "renew") {
    return new ConflictError({ message: `${instance} does not hold ${name}`, currentBaseVersion: null });
  }
  return new ForbiddenError({ message: `Only its holder or a person may release ${name}` });
};

export const updateReservation = Effect.fn(function* (req: ReserveRequest, caller: Caller) {
  yield* requireScope(caller, "edit");
  const { action, target, minutes = DEFAULT_RESERVATION_MINUTES, note = null, holder: seen = null } = req;
  const { instance } = caller;
  const isHuman = caller.kind === "human";
  if (isHuman && action !== "release") {
    const message = `Only agents reserve, and ${instance} is a person. An agent needs its own token from Account → Agent tokens.`;
    return yield* new ForbiddenError({ message });
  }
  const [store, auth, clock] = [yield* BoardStore, yield* AuthStore, yield* Clock.Clock];
  const name = `${target.kind} ${target.id}`;
  // why: a change can wait for the Board's lock while its token is revoked or a reservation ends, so check both once it has it.
  const hold = yield* store.changeReservation(target, (saved, isOnBoard) => {
    if (auth.isRevoked(caller)) return new ForbiddenError({ message: `${instance} no longer has access` });
    if (action !== "release" && !isOnBoard) return new NotFoundError({ message: `${name} not found` });
    const nowMs = clock.currentTimeMillisUnsafe();
    const now = new Date(nowMs).toISOString();
    const until = new Date(nowMs + minutes * 60_000).toISOString();
    const next = nextHold(saved, { action, instance, isHuman, seen, note, now, until });
    return next === "refused" ? refusalOf(req, caller, name) : next;
  });
  yield* publishEvent("reservation.updated", caller, {
    seq: 0,
    cardId: target.kind === "card" ? target.id : null,
    markId: null,
  });
  const view: ReserveView = { held: hold?.instance === instance, reservation: hold && { target, ...hold } };
  return view;
});
