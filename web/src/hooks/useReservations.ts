import { useEffect, useState } from "react";
import type { Reservation } from "../engine/reservations";
import type { DeskClient } from "../engine/server-sync/deskClient";

const NONE: readonly Reservation[] = [];
// why: this browser's clock can run ahead of the server's, which decides when a reservation ends.
const MIN_REREAD_MS = 5000;

export function useReservations(client: DeskClient, rev: number): readonly Reservation[] {
  const [reservations, setReservations] = useState(NONE);
  useEffect(() => {
    if (rev === 0) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      const found = await client.reservations();
      if (stopped || found === null) return;
      setReservations(found.length === 0 ? NONE : found);
      if (found.length === 0) return;
      const firstEnd = Math.min(...found.map(({ expiresAt }) => Date.parse(expiresAt) || 0));
      timer = setTimeout(() => void read(), Math.max(firstEnd - Date.now(), MIN_REREAD_MS));
    };
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client, rev]);
  return reservations;
}
