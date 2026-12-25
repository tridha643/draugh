import { Clock, Effect } from "effect";
import type { Caller } from "../domain/api.ts";
import type { BoardSummary } from "../domain/board.ts";
import { nextHold } from "../domain/reservation-hold.ts";
import {
  DEFAULT_RESERVATION_MINUTES,
  type ReservationsView,
  type ReservationTarget,
  type ReserveRequest,
  type ReserveView,
} from "../domain/reservations.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "../ports/errors.ts";
import { nowIso, publishEvent, requireScope } from "./feedback.ts";

const isOnBoard = ({ cards, canvasFrames }: BoardSummary, { kind, id }: ReservationTarget): boolean =>
  (kind === "card" ? cards : canvasFrames).some((item) => item.id === id);

export const readReservations = Effect.fn(function* (caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  const reservations = yield* store.readReservations(yield* nowIso);
  if (reservations.length === 0) return { reservations } satisfies ReservationsView;
  const board = yield* readBoardMeta(store);
  return { reservations: reservations.filter(({ target }) => isOnBoard(board, target)) } satisfies ReservationsView;
});

export const updateReservation = Effect.fn(function* (req: ReserveRequest, caller: Caller) {
  yield* requireScope(caller, "edit");
  const { action, target, minutes = DEFAULT_RESERVATION_MINUTES, note = null } = req;
  const isHuman = caller.kind === "human";
  if (isHuman && action !== "release") {
    return yield* new ForbiddenError({ message: "Only agents reserve. A person can edit anything or release it." });
  }
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const name = `${target.kind} ${target.id}`;
  if (action !== "release" && !isOnBoard(board, target)) {
    return yield* new NotFoundError({ message: `${name} not found` });
  }
  const { instance } = caller;
  const nowMs = yield* Clock.currentTimeMillis;
  const now = new Date(nowMs).toISOString();
  const until = new Date(nowMs + minutes * 60_000).toISOString();
  const refusal =
    action === "renew"
      ? new ConflictError({ message: `${instance} does not hold ${name}`, currentBaseVersion: null })
      : new ForbiddenError({ message: `Only its holder or a person may release ${name}` });
  const hold = yield* store.changeReservation(target, (saved) => {
    const next = nextHold(saved, { action, instance, isHuman, note, now, until });
    return next === "refused" ? refusal : next;
  });
  yield* publishEvent("reservation.updated", caller, {
    seq: board.seq,
    cardId: target.kind === "card" ? target.id : null,
    markId: null,
  });
  const view: ReserveView = { held: hold?.instance === instance, reservation: hold && { target, ...hold } };
  return view;
});
