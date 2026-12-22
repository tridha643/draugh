import type { Sql } from "postgres";
import type { InstanceId, MarkId } from "../../domain/board-ids.ts";
import type { MarkRecord, MarkTargetRef } from "../../domain/mark-record.ts";
import { markTargetRef } from "../../domain/mark-targets.ts";
import { decodeMarkRecord, type HistoryDelta } from "./records.ts";
import { textKey } from "./row-values.ts";

export const markRowOf = (key: string, mark: MarkRecord) => {
  const ref = markTargetRef(mark.target);
  return {
    board: key,
    id: mark.id,
    author: mark.author,
    idempotency_key: mark.idempotencyKey === undefined ? null : textKey(mark.idempotencyKey),
    target_kind: ref?.kind ?? null,
    target_id: ref ? textKey(ref.id) : null,
    submitted_at: mark.submittedAt ?? null,
    data: JSON.stringify(mark),
  };
};

export const readMarkChecked = async (db: Sql, key: string, id: MarkId): Promise<MarkRecord | null> => {
  const [row] = await db<{ board: string; data: string | null }[]>`
    select b.board, m.data
    from draugh_boards b
    left join draugh_marks m on m.board = b.board and m.id = ${id}
    where b.board = ${key}`;
  if (!row) throw new Error("Board deleted");
  return row.data === null ? null : decodeMarkRecord(row.data);
};

export const readMarkRow = async (tx: Sql, key: string, id: MarkId): Promise<MarkRecord | null> => {
  const [row] = await tx<{ data: string }[]>`select data from draugh_marks where board=${key} and id=${id}`;
  return row ? decodeMarkRecord(row.data) : null;
};

export const findMarkRetry = async (
  tx: Sql,
  key: string,
  author: InstanceId,
  idempotencyKey: string | undefined,
): Promise<MarkRecord | null> => {
  if (idempotencyKey === undefined) return null;
  const [row] = await tx<{ data: string }[]>`
    select data from draugh_marks
    where board=${key} and author=${author} and idempotency_key=${textKey(idempotencyKey)}
    order by ord limit 1`;
  return row ? decodeMarkRecord(row.data) : null;
};

export const upsertMarkRow = async (tx: Sql, key: string, mark: MarkRecord) => {
  const row = markRowOf(key, mark);
  await tx`
    insert into draugh_marks(board, id, author, idempotency_key, target_kind, target_id, submitted_at, data)
    values (${row.board}, ${row.id}, ${row.author}, ${row.idempotency_key}, ${row.target_kind}, ${row.target_id}, ${row.submitted_at}, ${row.data})
    on conflict (board, id) do update set
      ord = default,
      author = excluded.author,
      idempotency_key = excluded.idempotency_key,
      target_kind = excluded.target_kind,
      target_id = excluded.target_id,
      submitted_at = excluded.submitted_at,
      data = excluded.data`;
};

export const filterUnsentMarkIds = async (
  tx: Sql,
  key: string,
  picked: ReadonlyArray<MarkId>,
): Promise<ReadonlyArray<MarkId>> => {
  if (picked.length === 0) return [];
  const rows = await tx<{ id: string }[]>`
    select id from draugh_marks
    where board=${key} and id = any(${tx.array([...picked])}::text[])
      and submitted_at is not null and submitted_at <> ''`;
  const sent = new Set(rows.map((r) => r.id));
  return picked.filter((id) => !sent.has(id));
};

export const stampSubmittedMarks = async (tx: Sql, key: string, ids: ReadonlyArray<MarkId>, submittedAt: string) => {
  if (ids.length === 0) return;
  const rows = await tx<{ id: string; data: string }[]>`
    select id, data from draugh_marks where board=${key} and id = any(${tx.array([...ids])}::text[])`;
  for (const row of rows) {
    const updated: MarkRecord = { ...decodeMarkRecord(row.data), submittedAt };
    await tx`
      update draugh_marks set submitted_at=${submittedAt}, data=${JSON.stringify(updated)}
      where board=${key} and id=${updated.id}`;
  }
};

export const detachMarkTargets = async (
  tx: Sql,
  key: string,
  seq: number,
  targets: ReadonlyArray<MarkTargetRef>,
): Promise<Pick<HistoryDelta, "patchMarks">> => {
  if (!targets.length) return {};
  const kinds = targets.map((t) => t.kind);
  const ids = targets.map((t) => textKey(t.id));
  const rows = await tx<{ data: string }[]>`
    select data from draugh_marks
    where board=${key}
      and (target_kind, target_id) in (
        select * from unnest(${tx.array(kinds)}::text[], ${tx.array(ids)}::text[])
      )
    order by ord`;
  const freed: Array<MarkRecord> = [];
  for (const row of rows) {
    const mark = decodeMarkRecord(row.data);
    const next: MarkRecord = {
      ...mark,
      seq,
      feedbackSeq: mark.feedbackSeq ?? mark.seq,
      target: { cardId: null, x: mark.anchor.x, y: mark.anchor.y, w: 0, h: 0 },
    };
    freed.push(next);
    await tx`
      update draugh_marks set target_kind=null, target_id=null, data=${JSON.stringify(next)}
      where board=${key} and id=${next.id}`;
  }
  return freed.length ? { patchMarks: freed } : {};
};
