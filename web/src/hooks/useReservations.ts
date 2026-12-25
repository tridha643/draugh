import { useCallback, useEffect, useState } from "react";
import type { Reservation } from "../engine/reservations";
import type { DeskClient } from "../engine/server-sync/deskClient";

const NONE: readonly Reservation[] = [];
// why: this browser's clock can run ahead of the server's, which decides when a reservation ends.
const MIN_REREAD_MS = 5000;
// why: a claim through another Draugh process on the same database sends no event here, and a read can fail.
const MAX_REREAD_MS = 30_000;

const nextReadIn = (reservations: readonly Reservation[]): number => {
  const firstEnd = Math.min(...reservations.map(({ expiresAt }) => Date.parse(expiresAt) || 0));
  return Math.min(Math.max(firstEnd - Date.now(), MIN_REREAD_MS), MAX_REREAD_MS);
};

export function useReservations(client: DeskClient, rev: number) {
  const [reservations, setReservations] = useState(NONE);
  const [releases, setReleases] = useState(0);
  useEffect(() => {
    if (rev === 0) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      clearTimeout(timer);
      if (document.hidden) return;
      const found = await client.reservations.list();
      if (stopped || found === undefined) return;
      if (found !== null) setReservations(found.length === 0 ? NONE : found);
      clearTimeout(timer);
      timer = setTimeout(() => void read(), nextReadIn(found ?? NONE));
    };
    const onVisibility = (): void => void read();
    document.addEventListener("visibilitychange", onVisibility);
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, rev, releases]);
  const releaseReservation = useCallback(async (reservation: Reservation): Promise<boolean> => {
    const released = await client.reservations.release(reservation);
    setReleases((n) => n + 1);
    return released;
  }, [client]);
  return { reservations, releaseReservation };
}

export function useReleaseNotice(
  release: (reservation: Reservation) => Promise<boolean>,
  onNotify: (message: string) => void,
): (reservation: Reservation) => Promise<void> {
  return useCallback(async (reservation) => {
    if (!(await release(reservation))) onNotify("Not released. Another agent may hold it now.");
  }, [release, onNotify]);
}
