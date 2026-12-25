import type { ISql } from "postgres";
import type { CardId } from "../../domain/board-ids.ts";
import type { Edge } from "../../domain/card-edges.ts";
import type { MarkTargetRef } from "../../domain/mark-record.ts";
import { edgeTargetId } from "../../domain/mark-targets.ts";
import { decodeEdge } from "./records.ts";

interface EdgeRow {
  readonly ord: number;
  readonly edge: Edge;
}

export const readEdgeRows = async (tx: ISql, key: string): Promise<ReadonlyArray<EdgeRow>> => {
  const rows = await tx<{ ord: number; data: string }[]>`
    select ord, data from draugh_edges where board=${key} order by ord`;
  return rows.map((r) => ({ ord: r.ord, edge: decodeEdge(r.data) }));
};

export const lastOrdinal = (rows: readonly { readonly ord: number }[]) => rows.at(-1)?.ord ?? -1;

const edgeKeyOf = (from: string, to: string) => `${from}\u0000${to}`;

const dedupeEdges = (edges: ReadonlyArray<Edge>): ReadonlyArray<Edge> => {
  const seen = new Map<string, Edge>();
  for (const edge of edges) seen.set(edgeKeyOf(edge.from, edge.to), edge);
  return [...seen.values()];
};

export const replaceIncomingEdgeRows = async (
  tx: ISql,
  key: string,
  id: CardId,
  existing: ReadonlyArray<EdgeRow>,
  next: ReadonlyArray<Edge>,
): Promise<ReadonlyArray<MarkTargetRef>> => {
  const deduped = dedupeEdges(next);
  const nextKeys = new Set(deduped.map((e) => edgeKeyOf(e.from, e.to)));
  const removed: Array<MarkTargetRef> = [];
  const keptOrds = new Map<string, number>();
  let maxOrd = lastOrdinal(existing);
  for (const row of existing) {
    const ek = edgeKeyOf(row.edge.from, row.edge.to);
    if (row.edge.to === id) {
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

export const upsertEdgeRow = async (tx: ISql, key: string, edge: Edge, existing: ReadonlyArray<EdgeRow>) => {
  const found = existing.find((r) => r.edge.from === edge.from && r.edge.to === edge.to);
  if (found !== undefined) {
    await tx`update draugh_edges set data=${JSON.stringify(edge)} where board=${key} and from_card=${edge.from} and to_card=${edge.to}`;
    return;
  }
  const maxOrd = lastOrdinal(existing);
  await tx`
    insert into draugh_edges(board, from_card, to_card, ord, data)
    values (${key}, ${edge.from}, ${edge.to}, ${maxOrd + 1}, ${JSON.stringify(edge)})`;
};

export const deleteEdgeRow = async (tx: ISql, key: string, from: CardId, to: CardId) => {
  await tx`delete from draugh_edges where board=${key} and from_card=${from} and to_card=${to}`;
};

export const deleteTouchingEdgeRows = async (
  tx: ISql,
  key: string,
  id: CardId,
): Promise<ReadonlyArray<MarkTargetRef>> => {
  const rows = await tx<{ from_card: string; to_card: string }[]>`
    delete from draugh_edges where board=${key} and (from_card=${id} or to_card=${id})
    returning from_card, to_card`;
  return rows.map((r) => ({ kind: "edge", id: edgeTargetId({ from: r.from_card, to: r.to_card }) }));
};
