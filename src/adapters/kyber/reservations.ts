import { Effect, Schema } from "effect";
import type { ISql, Sql } from "postgres";
import type { InstanceId } from "../../domain/board-ids.ts";
import type { Hold } from "../../domain/reservation-hold.ts";
import { ReservationTarget } from "../../domain/reservations.ts";
import type { BoardStoreShape } from "../../ports/board-store.ts";
import { runDatabaseCall } from "./database.ts";

const decodeTarget = Schema.decodeUnknownSync(ReservationTarget);

const readHold = async (tx: ISql, key: string, { kind, id }: ReservationTarget): Promise<Hold | null> => {
  const [hold] = await tx<Hold[]>`
    select instance,note,since,expires_at as "expiresAt",wanted_by as "wantedBy" from draugh_reservations
    where board=${key} and kind=${kind} and id=${id}`;
  return hold ?? null;
};

const saveHold = async (tx: ISql, key: string, { kind, id }: ReservationTarget, hold: Hold | null) => {
  await tx`delete from draugh_reservations where board=${key} and kind=${kind} and id=${id}`;
  if (hold === null) return;
  const { instance, note, since, expiresAt, wantedBy } = hold;
  await tx`insert into draugh_reservations(board,kind,id,instance,note,since,expires_at,wanted_by)
    values(${key},${kind},${id},${instance},${note},${since},${expiresAt},${wantedBy})`;
};

export const boardReservations = (
  sql: Sql,
  key: string,
  requireOpen: () => void,
): Pick<BoardStoreShape, "readReservations" | "changeReservation"> => ({
  readReservations: (now) =>
    runDatabaseCall(async () => {
      const rows = await sql<(Hold & { readonly kind: string; readonly id: string })[]>`
        select kind,id,instance,note,since,expires_at as "expiresAt",wanted_by as "wantedBy" from draugh_reservations
        where board=${key} and expires_at > ${now} order by since,kind,id`;
      return rows.map(({ kind, id, ...hold }) => ({ target: decodeTarget({ kind, id }), ...hold }));
    }),
  changeReservation: (target, change) =>
    runDatabaseCall(() =>
      sql.begin(async (tx) => {
        // why: two agents can claim at once, so claims on a Board take turns.
        const [board] = await tx`select board from draugh_boards where board=${key} for update`;
        if (!board) throw new Error("Board deleted");
        requireOpen();
        const next = change(await readHold(tx, key, target));
        if (!(next instanceof Error)) await saveHold(tx, key, target, next);
        return { next };
      }),
    ).pipe(Effect.flatMap(({ next }) => (next instanceof Error ? Effect.fail(next) : Effect.succeed(next)))),
});

export const dropReservations = (sql: Sql, boards: ReadonlyArray<string>, instance: InstanceId) =>
  runDatabaseCall(() =>
    sql.begin(async (tx) => {
      const keys = [...boards];
      await tx`delete from draugh_reservations where board = any(${keys}::text[]) and instance=${instance}`;
      await tx`update draugh_reservations set wanted_by=null
        where board = any(${keys}::text[]) and wanted_by=${instance}`;
    }),
  ).pipe(Effect.asVoid);
