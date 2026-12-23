import type { Sql } from "postgres";
import type { CardId } from "../../domain/board-ids.ts";
import { decodeStoredCard, type StoredCard } from "./records.ts";

export const readCardRow = async (db: Sql, key: string, id: CardId): Promise<StoredCard | null> => {
  const [row] = await db<{ data: string }[]>`select data from draugh_cards where board=${key} and id=${id}`;
  return row ? decodeStoredCard(row.data) : null;
};

export const readCardChecked = async (db: Sql, key: string, id: CardId): Promise<StoredCard | null> => {
  const [row] = await db<{ board: string; data: string | null }[]>`
    select b.board, c.data
    from draugh_boards b
    left join draugh_cards c on c.board = b.board and c.id = ${id}
    where b.board = ${key}`;
  if (!row) throw new Error("Board deleted");
  return row.data === null ? null : decodeStoredCard(row.data);
};

export const readCardsByIds = async (
  tx: Sql,
  key: string,
  ids: ReadonlyArray<string>,
): Promise<ReadonlyArray<StoredCard>> => {
  const rows = await tx<{ data: string }[]>`
    select data from draugh_cards where board=${key} and id = any(${tx.array([...ids])}::text[]) order by ord`;
  return rows.map((row) => decodeStoredCard(row.data));
};

export const readCardIdSet = async (tx: Sql, key: string, ids: ReadonlyArray<CardId>): Promise<ReadonlySet<string>> => {
  const rows = await tx<{ id: string }[]>`
    select id from draugh_cards where board=${key} and id = any(${tx.array([...ids])}::text[])`;
  return new Set(rows.map((r) => r.id));
};

export const upsertCardRow = async (tx: Sql, key: string, card: StoredCard) => {
  const data = JSON.stringify(card);
  await tx`
    insert into draugh_cards(board, id, base_version, data)
    values (${key}, ${card.id}, ${card.baseVersion}, ${data})
    on conflict (board, id) do update set
      ord = default,
      base_version = excluded.base_version,
      data = excluded.data`;
};

export const deleteCardRow = async (tx: Sql, key: string, id: CardId) => {
  await tx`delete from draugh_cards where board=${key} and id=${id}`;
};

export const readRevisionNumbers = async (tx: Sql, key: string, ids: CardId[]) => {
  const rows = await tx<{ card: string; rev: number }[]>`
    select card,max(rev) rev from draugh_card_revisions
    where board=${key} and card = any(${tx.array(ids)}::text[]) group by card`;
  const newest = new Map(rows.map((row) => [row.card, row.rev]));
  return (id: CardId, current?: StoredCard, restored = 0) =>
    Math.max(restored, current?.rev ?? 0, newest.get(id) ?? 0) + 1;
};
