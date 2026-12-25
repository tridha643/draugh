interface ReservationTarget {
  readonly kind: "card" | "frame";
  readonly id: string;
}

export interface Reservation {
  readonly target: ReservationTarget;
  readonly instance: string;
  readonly since: string;
  readonly expiresAt: string;
  readonly note?: string | undefined;
  readonly wantedBy?: string | undefined;
}
