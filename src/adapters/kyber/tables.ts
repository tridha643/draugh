import { Schema } from "effect";
import type { Sql } from "postgres";
import type {
  AgentPrimitive,
  CanvasFrame,
  CanvasShape,
  CardId,
  Edge,
  InstanceId,
  MarkId,
  MarkRecord,
  MarkTargetKind,
} from "../../domain/board.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../../domain/limits.ts";
import { edgeTargetId, markTargetRef } from "../../domain/mark-targets.ts";
import {
  decodeBoardFile,
  decodeEdge,
  decodeMarkRecord,
  decodeStoredCard,
  type BoardFile,
  type CollectionDelta,
  type IdempotencyEntry,
  type IdempotencyFile,
  type StoredCard,
} from "./records.ts";

const BATCH_SIZE = 1000;

// These keys accept arbitrary JSON strings, including NUL, which Postgres text cannot store.
const textKey = (value: string) => JSON.stringify(value).slice(1, -1);
const decodeKey = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));

const insertBatched = async (tx: Sql, table: string, rows: ReadonlyArray<Record<string, string | number | null>>) => {
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    await tx`insert into ${tx(table)} ${tx(chunk)}`;
  }
};

const markRowOf = (key: string, mark: MarkRecord) => {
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

/** Replaces all six normalized per-record tables for `key` with the contents of `board`. */
export const writeBoardRecords = async (tx: Sql, key: string, board: BoardFile) => {
  await tx`delete from draugh_cards where board=${key}`;
  await tx`delete from draugh_edges where board=${key}`;
  await tx`delete from draugh_marks where board=${key}`;
  await tx`delete from draugh_canvas_shapes where board=${key}`;
  await tx`delete from draugh_canvas_frames where board=${key}`;
  await tx`delete from draugh_agent_primitives where board=${key}`;

  await insertBatched(
    tx,
    "draugh_cards",
    board.cards.map((card) => ({
      board: key,
      id: card.id,
      base_version: card.baseVersion,
      data: JSON.stringify(card),
    })),
  );
  await insertBatched(
    tx,
    "draugh_edges",
    board.edges.map((edge, ord) => ({
      board: key,
      from_card: edge.from,
      to_card: edge.to,
      ord,
      data: JSON.stringify(edge),
    })),
  );
  await insertBatched(
    tx,
    "draugh_marks",
    board.marks.map((mark) => markRowOf(key, mark)),
  );
  await insertBatched(
    tx,
    "draugh_canvas_shapes",
    (board.canvasShapes ?? []).map((shape, ord) => ({
      board: key,
      id: textKey(shape.id),
      ord,
      data: JSON.stringify(shape),
    })),
  );
  await insertBatched(
    tx,
    "draugh_canvas_frames",
    (board.canvasFrames ?? []).map((frame, ord) => ({
      board: key,
      id: textKey(frame.id),
      ord,
      data: JSON.stringify(frame),
    })),
  );
  await insertBatched(
    tx,
    "draugh_agent_primitives",
    (board.agentPrimitives ?? []).map((primitive, ord) => ({
      board: key,
      id: textKey(primitive.id),
      ord,
      data: JSON.stringify(primitive),
    })),
  );
};

/** Populates `draugh_idempotency` from a legacy `IdempotencyFile`, preserving insertion order and cap. */
export const writeIdempotencyEntries = async (tx: Sql, key: string, retries: IdempotencyFile) => {
  const entries = Object.entries(retries).slice(-MAX_IDEMPOTENCY_ENTRIES);
  const rows = entries.flatMap(([slot, entry]) => {
    const sep = slot.indexOf("\u0000");
    if (sep < 0) return [];
    return [
      {
        board: key,
        author: slot.slice(0, sep),
        key: textKey(slot.slice(sep + 1)),
        fingerprint: entry.fingerprint,
        sha: entry.sha,
        card: JSON.stringify(entry.card),
      },
    ];
  });
  await insertBatched(tx, "draugh_idempotency", rows);
};

interface AtomicBoardRow {
  readonly head: string | null;
  readonly state: string | null;
}

export interface LoadedBoard {
  readonly head: string | null;
  readonly board: BoardFile;
}

const assembleBoardStateSql = (db: Sql) => db`
  concat('{"seq":', b.seq,
  ',"palette":', to_json(b.palette)::text,
  ',"markCounter":', b.mark_counter,
  ',"cards":[', coalesce((select string_agg(data, ',' order by ord) from draugh_cards where board = b.board), ''),
  '],"edges":[', coalesce((select string_agg(data, ',' order by ord) from draugh_edges where board = b.board), ''),
  '],"marks":[', coalesce((select string_agg(data, ',' order by ord) from draugh_marks where board = b.board), ''),
  '],"canvasShapes":[', coalesce((select string_agg(data, ',' order by ord) from draugh_canvas_shapes where board = b.board), ''),
  '],"canvasFrames":[', coalesce((select string_agg(data, ',' order by ord) from draugh_canvas_frames where board = b.board), ''),
  '],"agentPrimitives":[', coalesce((select string_agg(data, ',' order by ord) from draugh_agent_primitives where board = b.board), ''),
  ']}')`;

/**
 * Reads the entire board state in one MVCC snapshot (lock-free outside a transaction).
 * When `unchanged` is provided and both `seq` and `head` match, returns `null` without scanning child tables.
 */
export const readBoardAtomic = async (
  db: Sql,
  key: string,
  unchanged?: { readonly seq: number; readonly head: string | null },
): Promise<LoadedBoard | null> => {
  const seq = unchanged?.seq ?? null;
  const head = unchanged?.head ?? null;
  const [row] = await db<AtomicBoardRow[]>`
    select
      b.head,
      case when b.seq is distinct from ${seq} or b.head is distinct from ${head}
        then ${assembleBoardStateSql(db)}
      end as state
    from draugh_boards b
    where b.board = ${key}`;
  if (!row) throw new Error("Board deleted");
  if (row.state === null) return null;
  return { head: row.head, board: decodeBoardFile(row.state) };
};

/** Writes a full history keyframe directly from the normalized tables without round-tripping through Node. */
export const saveKeyframeFromTables = async (
  tx: Sql,
  key: string,
  sha: string,
  author: InstanceId,
  message: string,
  at: string,
  card?: StoredCard,
) => {
  await tx`
    insert into draugh_history(board,sha,is_keyframe,state,delta,author,message,at,card,kind,rev,version)
    select
      b.board, ${sha}, true, ${assembleBoardStateSql(tx)}, null,
      ${author}, ${message}, ${at},
      ${card?.id ?? null}, ${card?.kind ?? null}, ${card?.rev ?? null}, ${card?.baseVersion ?? null}
    from draugh_boards b
    where b.board = ${key}`;
};

export const readCardRow = async (db: Sql, key: string, id: CardId): Promise<StoredCard | null> => {
  const [row] = await db<{ data: string }[]>`select data from draugh_cards where board=${key} and id=${id}`;
  return row ? decodeStoredCard(row.data) : null;
};

/** Single lock-free lookup that still verifies the board exists. */
export const readCardChecked = async (db: Sql, key: string, id: CardId): Promise<StoredCard | null> => {
  const [row] = await db<{ board: string; data: string | null }[]>`
    select b.board, c.data
    from draugh_boards b
    left join draugh_cards c on c.board = b.board and c.id = ${id}
    where b.board = ${key}`;
  if (!row) throw new Error("Board deleted");
  return row.data === null ? null : decodeStoredCard(row.data);
};

/** Single lock-free lookup that still verifies the board exists. */
export const readMarkChecked = async (db: Sql, key: string, id: MarkId): Promise<MarkRecord | null> => {
  const [row] = await db<{ board: string; data: string | null }[]>`
    select b.board, m.data
    from draugh_boards b
    left join draugh_marks m on m.board = b.board and m.id = ${id}
    where b.board = ${key}`;
  if (!row) throw new Error("Board deleted");
  return row.data === null ? null : decodeMarkRecord(row.data);
};

export const readCardsByIds = async (
  tx: Sql,
  key: string,
  ids: ReadonlyArray<string>,
): Promise<ReadonlyArray<StoredCard>> => {
  if (ids.length === 0) return [];
  const rows = await tx<{ id: string; data: string }[]>`
    select id, data from draugh_cards where board=${key} and id = any(${tx.array([...ids])}::text[])`;
  const byId = new Map(rows.map((r) => [r.id, decodeStoredCard(r.data)]));
  const out: Array<StoredCard> = [];
  for (const id of ids) {
    const card = byId.get(id);
    if (card !== undefined) out.push(card);
  }
  return out;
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

export interface EdgeRow {
  readonly from_card: string;
  readonly to_card: string;
  readonly ord: number;
  readonly edge: Edge;
}

export const readEdgeRows = async (tx: Sql, key: string): Promise<ReadonlyArray<EdgeRow>> => {
  const rows = await tx<{ from_card: string; to_card: string; ord: number; data: string }[]>`
    select from_card, to_card, ord, data from draugh_edges where board=${key} order by ord`;
  return rows.map((r) => ({ from_card: r.from_card, to_card: r.to_card, ord: r.ord, edge: decodeEdge(r.data) }));
};

const edgeKeyOf = (from: string, to: string) => `${from}\u0000${to}`;

const dedupeEdges = (edges: ReadonlyArray<Edge>): ReadonlyArray<Edge> => {
  const seen = new Map<string, Edge>();
  for (const edge of edges) seen.set(edgeKeyOf(edge.from, edge.to), edge);
  return [...seen.values()];
};

export interface RemovedTarget {
  readonly kind: MarkTargetKind;
  readonly id: string;
}

/** Applies `replaceIncomingEdges` in `draugh_edges` and returns targets of any removed edges. */
export const replaceIncomingEdgeRows = async (
  tx: Sql,
  key: string,
  id: CardId,
  existing: ReadonlyArray<EdgeRow>,
  next: ReadonlyArray<Edge>,
): Promise<ReadonlyArray<RemovedTarget>> => {
  const deduped = dedupeEdges(next);
  const nextKeys = new Set(deduped.map((e) => edgeKeyOf(e.from, e.to)));
  const removed: Array<RemovedTarget> = [];
  const keptOrds = new Map<string, number>();
  let maxOrd = -1;
  for (const row of existing) {
    if (row.ord > maxOrd) maxOrd = row.ord;
    const ek = edgeKeyOf(row.from_card, row.to_card);
    if (row.to_card === id) {
      if (!nextKeys.has(ek)) removed.push({ kind: "edge", id: edgeTargetId(row.edge) });
    } else {
      keptOrds.set(ek, row.ord);
    }
  }
  await tx`delete from draugh_edges where board=${key} and to_card=${id}`;
  if (deduped.length > 0) {
    const rows = deduped.map((edge) => {
      const existingOrd = keptOrds.get(edgeKeyOf(edge.from, edge.to));
      const ord = existingOrd ?? ++maxOrd;
      return { board: key, from_card: edge.from, to_card: edge.to, ord, data: JSON.stringify(edge) };
    });
    await tx`
      insert into draugh_edges ${tx(rows)}
      on conflict (board, from_card, to_card) do update set
        ord = excluded.ord,
        data = excluded.data`;
  }
  return removed;
};

export const upsertEdgeRow = async (tx: Sql, key: string, edge: Edge, existing: ReadonlyArray<EdgeRow>) => {
  const found = existing.find((r) => r.from_card === edge.from && r.to_card === edge.to);
  if (found !== undefined) {
    await tx`update draugh_edges set data=${JSON.stringify(edge)} where board=${key} and from_card=${edge.from} and to_card=${edge.to}`;
    return;
  }
  const maxOrd = existing.reduce((max, r) => (r.ord > max ? r.ord : max), -1);
  await tx`
    insert into draugh_edges(board, from_card, to_card, ord, data)
    values (${key}, ${edge.from}, ${edge.to}, ${maxOrd + 1}, ${JSON.stringify(edge)})`;
};

export const deleteEdgeRow = async (tx: Sql, key: string, from: CardId, to: CardId) => {
  await tx`delete from draugh_edges where board=${key} and from_card=${from} and to_card=${to}`;
};

export const deleteTouchingEdgeRows = async (
  tx: Sql,
  key: string,
  id: CardId,
): Promise<ReadonlyArray<RemovedTarget>> => {
  const rows = await tx<{ from_card: string; to_card: string }[]>`
    delete from draugh_edges where board=${key} and (from_card=${id} or to_card=${id})
    returning from_card, to_card`;
  return rows.map((r) => ({ kind: "edge", id: edgeTargetId({ from: r.from_card, to: r.to_card }) }));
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

/** Frees marks pinned to any of `targets` in place (preserving `ord`) and returns the freed records. */
export const detachMarkTargets = async (
  tx: Sql,
  key: string,
  seq: number,
  targets: ReadonlyArray<RemovedTarget>,
): Promise<ReadonlyArray<MarkRecord>> => {
  if (targets.length === 0) return [];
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
  return freed;
};

export interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly card: StoredCard;
}

export const findIdempotencyEntry = async (
  tx: Sql,
  key: string,
  author: InstanceId,
  idempotencyKey: string,
): Promise<IdempotencyRecord | null> => {
  const [row] = await tx<{ fingerprint: string; card: string }[]>`
    select fingerprint, card from draugh_idempotency
    where board=${key} and author=${author} and key=${textKey(idempotencyKey)}`;
  return row ? { fingerprint: row.fingerprint, card: decodeStoredCard(row.card) } : null;
};

export const saveIdempotencyEntry = async (
  tx: Sql,
  key: string,
  author: InstanceId,
  idempotencyKey: string,
  entry: IdempotencyEntry,
) => {
  await tx`
    insert into draugh_idempotency(board, author, key, fingerprint, sha, card)
    values (${key}, ${author}, ${textKey(idempotencyKey)}, ${entry.fingerprint}, ${entry.sha}, ${JSON.stringify(entry.card)})
    on conflict (board, author, key) do update set
      ordinal = default,
      fingerprint = excluded.fingerprint,
      sha = excluded.sha,
      card = excluded.card`;
  await tx`
    delete from draugh_idempotency
    where board=${key}
      and ordinal < (
        select ordinal from draugh_idempotency
        where board=${key}
        order by ordinal desc
        offset ${MAX_IDEMPOTENCY_ENTRIES - 1}
        limit 1
      )`;
};

type CanvasTable = "draugh_canvas_shapes" | "draugh_canvas_frames" | "draugh_agent_primitives";

interface RawCollectionRow {
  readonly id: string;
  readonly ord: number;
  readonly data: string;
}

const readCollectionRows = async (tx: Sql, table: CanvasTable, key: string): Promise<ReadonlyArray<RawCollectionRow>> =>
  (await tx<RawCollectionRow[]>`select id, ord, data from ${tx(table)} where board=${key} order by ord`).map((row) => ({
    ...row,
    id: decodeKey(`"${row.id}"`),
  }));

const sameIds = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

const dedupeById = <T extends { readonly id: string }>(items: ReadonlyArray<T>): ReadonlyArray<T> => {
  const map = new Map<string, T>();
  for (const item of items) map.set(item.id, item);
  return [...map.values()];
};

interface CollectionRowWrite {
  readonly board: string;
  readonly id: string;
  readonly ord: number;
  readonly data: string;
}

interface CollectionSyncPlan<T extends { readonly id: string }> {
  readonly removed: ReadonlyArray<string>;
  readonly upsertRows: ReadonlyArray<CollectionRowWrite>;
  readonly reorderIds: ReadonlyArray<string>;
  readonly reorderOrds: ReadonlyArray<number>;
  readonly delta: CollectionDelta<T> | undefined;
}

const buildCollectionDelta = <T extends { readonly id: string }>(
  upsert: ReadonlyArray<T>,
  remove: ReadonlyArray<string>,
  order: ReadonlyArray<string> | undefined,
): CollectionDelta<T> | undefined => {
  if (upsert.length === 0 && remove.length === 0 && order === undefined) return undefined;
  return {
    ...(upsert.length ? { upsert } : {}),
    ...(remove.length ? { remove } : {}),
    ...(order ? { order } : {}),
  };
};

const computeRowChanges = <T extends { readonly id: string }>(
  key: string,
  before: ReadonlyArray<RawCollectionRow>,
  beforeById: ReadonlyMap<string, RawCollectionRow>,
  after: ReadonlyArray<T>,
  reordered: boolean,
) => {
  let maxOrd = before.reduce((max, r) => (r.ord > max ? r.ord : max), -1);
  const upsertItems: Array<T> = [];
  const upsertRows: Array<CollectionRowWrite> = [];
  const reorderIds: Array<string> = [];
  const reorderOrds: Array<number> = [];

  for (const [index, item] of after.entries()) {
    const prior = beforeById.get(item.id);
    const data = JSON.stringify(item);
    const targetOrd = reordered ? index : (prior?.ord ?? ++maxOrd);
    if (prior === undefined || prior.data !== data) {
      upsertItems.push(item);
      upsertRows.push({ board: key, id: textKey(item.id), ord: targetOrd, data });
    } else if (reordered && prior.ord !== index) {
      reorderIds.push(item.id);
      reorderOrds.push(index);
    }
  }
  return { upsertItems, upsertRows, reorderIds, reorderOrds };
};

const planCollectionSync = <T extends { readonly id: string }>(
  key: string,
  before: ReadonlyArray<RawCollectionRow>,
  afterInput: ReadonlyArray<T>,
): CollectionSyncPlan<T> => {
  const after = dedupeById(afterInput);
  const beforeById = new Map(before.map((r) => [r.id, r]));
  const afterIds = new Set(after.map((item) => item.id));
  const removed = before.filter((r) => !afterIds.has(r.id)).map((r) => r.id);
  const defaultOrder = [
    ...before.filter((r) => afterIds.has(r.id)).map((r) => r.id),
    ...after.filter((item) => !beforeById.has(item.id)).map((item) => item.id),
  ];
  const afterOrder = after.map((item) => item.id);
  const reordered = !sameIds(defaultOrder, afterOrder);
  const changes = computeRowChanges(key, before, beforeById, after, reordered);
  const delta = buildCollectionDelta(changes.upsertItems, removed, reordered ? afterOrder : undefined);
  return { removed, ...changes, delta };
};

const applyCollectionSync = async <T extends { readonly id: string }>(
  tx: Sql,
  table: CanvasTable,
  key: string,
  after: ReadonlyArray<T>,
): Promise<{ readonly delta: CollectionDelta<T> | undefined; readonly removed: ReadonlyArray<string> }> => {
  const before = await readCollectionRows(tx, table, key);
  const plan = planCollectionSync(key, before, after);
  if (plan.removed.length > 0) {
    await tx`delete from ${tx(table)} where board=${key} and id = any(${tx.array(plan.removed.map(textKey))}::text[])`;
  }
  for (let i = 0; i < plan.upsertRows.length; i += BATCH_SIZE) {
    const chunk = plan.upsertRows.slice(i, i + BATCH_SIZE);
    await tx`
      insert into ${tx(table)} ${tx(chunk)}
      on conflict (board, id) do update set
        ord = excluded.ord,
        data = excluded.data`;
  }
  if (plan.reorderIds.length > 0) {
    await tx`
      update ${tx(table)} as t set ord = u.ord
      from unnest(${tx.array(plan.reorderIds.map(textKey))}::text[], ${tx.array([...plan.reorderOrds])}::int[]) as u(id, ord)
      where t.board=${key} and t.id = u.id`;
  }
  return { delta: plan.delta, removed: plan.removed };
};

export const syncCanvasShapes = (tx: Sql, key: string, shapes: ReadonlyArray<CanvasShape>) =>
  applyCollectionSync(tx, "draugh_canvas_shapes", key, shapes);

export const syncCanvasFrames = (tx: Sql, key: string, frames: ReadonlyArray<CanvasFrame>) =>
  applyCollectionSync(tx, "draugh_canvas_frames", key, frames);

export const syncAgentPrimitives = (tx: Sql, key: string, primitives: ReadonlyArray<AgentPrimitive>) =>
  applyCollectionSync(tx, "draugh_agent_primitives", key, primitives);
