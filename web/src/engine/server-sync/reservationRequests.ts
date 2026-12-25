import type { Reservation } from "../reservations";
import { toReservations } from "./reservationDecode";
import type { WriteOutbox } from "./writeOutbox";

export class ReservationRequests {
  readonly #outbox: WriteOutbox;

  constructor(outbox: WriteOutbox) {
    this.#outbox = outbox;
  }

  async list(): Promise<readonly Reservation[] | null | undefined> {
    return toReservations(await this.#outbox.send("/v1/reservations", "GET"));
  }

  async release({ target, instance, since }: Reservation): Promise<boolean> {
    const body = { action: "release", target, holder: { instance, since } };
    return (await this.#outbox.send("/v1/reservations", "POST", body)) !== null;
  }
}
