import { Schema } from "effect";
import type { Sql } from "postgres";
import type { MarkTargetKind, MarkTargetRef } from "../../domain/mark-record.ts";
import type { CanvasEdit } from "../../ports/board-store.ts";
import type { CollectionDelta, HistoryDelta } from "./records.ts";
import { rowBatches, textKey } from "./row-values.ts";
import { detachMarkTargets } from "./mark-rows.ts";
import { lastOrdinal } from "./edge-rows.ts";

const decodeKey = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));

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
  let maxOrd = lastOrdinal(before);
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
  const reordered = afterOrder.some((id, index) => id !== defaultOrder[index]);
  const changes = computeRowChanges(key, before, beforeById, after, reordered);
  const delta = buildCollectionDelta(changes.upsertItems, removed, reordered ? afterOrder : undefined);
  return { removed, ...changes, delta };
};

const applyCollectionSync = async <T extends { readonly id: string }>(
  tx: Sql,
  table: CanvasTable,
  key: string,
  after: ReadonlyArray<T> | undefined,
  kind: MarkTargetKind,
  removed: MarkTargetRef[],
): Promise<CollectionDelta<T> | undefined> => {
  if (after === undefined) return undefined;
  const before = await readCollectionRows(tx, table, key);
  const plan = planCollectionSync(key, before, after);
  if (plan.removed.length > 0) {
    await tx`delete from ${tx(table)} where board=${key} and id = any(${tx.array(plan.removed.map(textKey))}::text[])`;
  }
  for (const chunk of rowBatches(plan.upsertRows)) {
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
  for (const id of plan.removed) removed.push({ kind, id });
  return plan.delta;
};

export const syncCanvasChanges = async (
  tx: Sql,
  key: string,
  seq: number,
  edit: CanvasEdit,
): Promise<Omit<HistoryDelta, "seq" | "markCounter">> => {
  const removed: MarkTargetRef[] = [];
  const canvasShapes = await applyCollectionSync(tx, "draugh_canvas_shapes", key, edit.canvasShapes, "shape", removed);
  const canvasFrames = await applyCollectionSync(tx, "draugh_canvas_frames", key, edit.canvasFrames, "frame", removed);
  const agentPrimitives = await applyCollectionSync(
    tx,
    "draugh_agent_primitives",
    key,
    edit.agentPrimitives,
    "primitive",
    removed,
  );
  return {
    ...(canvasShapes && { canvasShapes }),
    ...(canvasFrames && { canvasFrames }),
    ...(agentPrimitives && { agentPrimitives }),
    ...(await detachMarkTargets(tx, key, seq, removed)),
  };
};
