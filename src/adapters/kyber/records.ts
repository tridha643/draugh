import { Schema } from "effect";
import type { Sql } from "postgres";
import {
  AgentPrimitive,
  BaseVersion,
  CanvasFrame,
  CanvasShape,
  CardId,
  CardKind,
  CardMeta,
  Edge,
  Frame,
  HtmlKits,
  InstanceId,
  MarkId,
  MarkRecord,
  Palette,
  Seq,
  replaceIncomingEdges,
  type CardRecord,
} from "../../domain/board.ts";

/** Number of commits between full board keyframes in `draugh_history`. */
export const KEYFRAME_INTERVAL = 64;

const StoredCard = Schema.Struct({
  id: CardId,
  kind: CardKind,
  title: Schema.String,
  frame: Frame,
  baseVersion: BaseVersion,
  rev: Schema.Int,
  seq: Seq,
  author: InstanceId,
  updatedAt: Schema.String,
  kits: Schema.optionalKey(HtmlKits),
  meta: Schema.optionalKey(CardMeta),
});
export type StoredCard = typeof StoredCard.Type;

const BoardFile = Schema.Struct({
  seq: Seq,
  palette: Palette,
  markCounter: Schema.Int,
  cards: Schema.Array(StoredCard),
  edges: Schema.Array(Edge),
  marks: Schema.Array(MarkRecord),
  /** Absent in boards written before `canvas_draw` existed. */
  agentPrimitives: Schema.optionalKey(Schema.Array(AgentPrimitive)),
  /** Absent in boards written before human canvas shapes persisted. */
  canvasShapes: Schema.optionalKey(Schema.Array(CanvasShape)),
  canvasFrames: Schema.optionalKey(Schema.Array(CanvasFrame)),
});
export type BoardFile = typeof BoardFile.Type;

export const decodeStoredCard = Schema.decodeUnknownSync(Schema.fromJsonString(StoredCard));
export const decodeEdge = Schema.decodeUnknownSync(Schema.fromJsonString(Edge));
export const decodeMarkRecord = Schema.decodeUnknownSync(Schema.fromJsonString(MarkRecord));
export const decodePalette = Schema.decodeUnknownSync(Palette);
export const decodeBoardFile = Schema.decodeUnknownSync(Schema.fromJsonString(BoardFile));

/** Replay record: the card as committed by `sha`; the body is addressed by its SHA-256 version. */
const IdempotencyEntry = Schema.Struct({ fingerprint: Schema.String, sha: Schema.String, card: StoredCard });
export type IdempotencyEntry = typeof IdempotencyEntry.Type;

const IdempotencyFile = Schema.Record(Schema.String, IdempotencyEntry);
export type IdempotencyFile = typeof IdempotencyFile.Type;

export const decodeRetries = Schema.decodeUnknownSync(Schema.fromJsonString(IdempotencyFile));
export const EMPTY_BOARD: BoardFile = { seq: 0, palette: "night", markCounter: 0, cards: [], edges: [], marks: [] };

const collectionDeltaSchema = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    upsert: Schema.optionalKey(Schema.Array(item)),
    remove: Schema.optionalKey(Schema.Array(Schema.String)),
    order: Schema.optionalKey(Schema.Array(Schema.String)),
  });

export interface CollectionDelta<T extends { readonly id: string }> {
  readonly upsert?: ReadonlyArray<T>;
  readonly remove?: ReadonlyArray<string>;
  readonly order?: ReadonlyArray<string>;
}

const HistoryDelta = Schema.Struct({
  seq: Seq,
  markCounter: Schema.Int,
  palette: Schema.optionalKey(Palette),
  upsertCards: Schema.optionalKey(Schema.Array(StoredCard)),
  deleteCardIds: Schema.optionalKey(Schema.Array(CardId)),
  replaceIncoming: Schema.optionalKey(Schema.Struct({ id: CardId, edges: Schema.Array(Edge) })),
  upsertEdge: Schema.optionalKey(Edge),
  removeEdge: Schema.optionalKey(Schema.Struct({ from: CardId, to: CardId })),
  upsertMarks: Schema.optionalKey(Schema.Array(MarkRecord)),
  patchMarks: Schema.optionalKey(Schema.Array(MarkRecord)),
  submitMarks: Schema.optionalKey(Schema.Struct({ ids: Schema.Array(MarkId), submittedAt: Schema.String })),
  canvasShapes: Schema.optionalKey(collectionDeltaSchema(CanvasShape)),
  canvasFrames: Schema.optionalKey(collectionDeltaSchema(CanvasFrame)),
  agentPrimitives: Schema.optionalKey(collectionDeltaSchema(AgentPrimitive)),
});
export type HistoryDelta = typeof HistoryDelta.Type;
export const decodeHistoryDelta = Schema.decodeUnknownSync(Schema.fromJsonString(HistoryDelta));

const applyCardDelta = (
  cards: ReadonlyArray<StoredCard>,
  delta: Pick<HistoryDelta, "upsertCards" | "deleteCardIds">,
): ReadonlyArray<StoredCard> => {
  let next = cards;
  if (delta.upsertCards) {
    for (const card of delta.upsertCards) next = [...next.filter((c) => c.id !== card.id), card];
  }
  if (delta.deleteCardIds) {
    const drop = new Set(delta.deleteCardIds);
    next = next.filter((c) => !drop.has(c.id));
  }
  return next;
};

const upsertEdgeInList = (edges: ReadonlyArray<Edge>, edge: Edge): ReadonlyArray<Edge> => {
  const index = edges.findIndex((e) => e.from === edge.from && e.to === edge.to);
  if (index === -1) return [...edges, edge];
  return edges.map((e, i) => (i === index ? edge : e));
};

const applyEdgeDelta = (
  edges: ReadonlyArray<Edge>,
  delta: Pick<HistoryDelta, "deleteCardIds" | "replaceIncoming" | "upsertEdge" | "removeEdge">,
): ReadonlyArray<Edge> => {
  let next = edges;
  if (delta.deleteCardIds) {
    const drop = new Set(delta.deleteCardIds);
    next = next.filter((e) => !drop.has(e.from) && !drop.has(e.to));
  }
  if (delta.replaceIncoming) {
    next = replaceIncomingEdges(next, delta.replaceIncoming.id, delta.replaceIncoming.edges);
  }
  if (delta.upsertEdge) next = upsertEdgeInList(next, delta.upsertEdge);
  if (delta.removeEdge) {
    const { from, to } = delta.removeEdge;
    next = next.filter((e) => !(e.from === from && e.to === to));
  }
  return next;
};

const applyMarkDelta = (
  marks: ReadonlyArray<MarkRecord>,
  delta: Pick<HistoryDelta, "upsertMarks" | "patchMarks" | "submitMarks">,
): ReadonlyArray<MarkRecord> => {
  let next = marks;
  if (delta.upsertMarks) {
    for (const mark of delta.upsertMarks) next = [...next.filter((m) => m.id !== mark.id), mark];
  }
  if (delta.patchMarks) {
    const byId = new Map(delta.patchMarks.map((m) => [m.id, m]));
    next = next.map((m) => byId.get(m.id) ?? m);
  }
  if (delta.submitMarks) {
    const targets = new Set(delta.submitMarks.ids);
    const { submittedAt } = delta.submitMarks;
    next = next.map((m) => (targets.has(m.id) ? { ...m, submittedAt } : m));
  }
  return next;
};

const reorderByIds = <T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  order: ReadonlyArray<string>,
): ReadonlyArray<T> => {
  const byId = new Map(items.map((item) => [item.id, item]));
  return order.map((id) => {
    const item = byId.get(id);
    if (item === undefined) throw new Error(`Missing item ${id} in history delta order`);
    return item;
  });
};

const applyCollectionDelta = <T extends { readonly id: string }>(
  current: ReadonlyArray<T>,
  delta: CollectionDelta<T>,
): ReadonlyArray<T> => {
  const removed = new Set(delta.remove ?? []);
  const upserted = new Map((delta.upsert ?? []).map((item) => [item.id, item]));
  const kept: Array<T> = [];
  for (const item of current) {
    if (removed.has(item.id)) continue;
    const replacement = upserted.get(item.id);
    if (replacement !== undefined) {
      kept.push(replacement);
      upserted.delete(item.id);
    } else {
      kept.push(item);
    }
  }
  for (const item of upserted.values()) kept.push(item);
  return delta.order === undefined ? kept : reorderByIds(kept, delta.order);
};

export const applyHistoryDelta = (board: BoardFile, delta: HistoryDelta): BoardFile => ({
  ...board,
  seq: delta.seq,
  markCounter: delta.markCounter,
  palette: delta.palette ?? board.palette,
  cards: applyCardDelta(board.cards, delta),
  edges: applyEdgeDelta(board.edges, delta),
  marks: applyMarkDelta(board.marks, delta),
  ...(delta.canvasShapes === undefined
    ? {}
    : { canvasShapes: applyCollectionDelta(board.canvasShapes ?? [], delta.canvasShapes) }),
  ...(delta.canvasFrames === undefined
    ? {}
    : { canvasFrames: applyCollectionDelta(board.canvasFrames ?? [], delta.canvasFrames) }),
  ...(delta.agentPrimitives === undefined
    ? {}
    : { agentPrimitives: applyCollectionDelta(board.agentPrimitives ?? [], delta.agentPrimitives) }),
});

export const saveBody = async (tx: Sql, key: string, version: BaseVersion, content: string) => {
  await tx`insert into draugh_bodies(board,version,body) values (${key},${version},${Buffer.from(content)}) on conflict do nothing`;
};

const loadBodies = async (
  sql: Sql,
  key: string,
  cards: ReadonlyArray<StoredCard>,
  previous?: Iterable<CardRecord>,
): Promise<Map<BaseVersion, string>> => {
  // Bodies are immutable by hash. Always take metadata and ordering from the new snapshot.
  const bodies = new Map<BaseVersion, string>();
  for (const card of previous ?? []) bodies.set(card.baseVersion, card.content);
  const missing = new Set<BaseVersion>();
  for (const card of cards) if (!bodies.has(card.baseVersion)) missing.add(card.baseVersion);
  if (missing.size) {
    const rows = await sql<
      { version: BaseVersion; body: Buffer }[]
    >`select version,body from draugh_bodies where board=${key} and version = any(${sql.array([...missing])}::text[])`;
    for (const row of rows) bodies.set(row.version, row.body.toString("utf8"));
  }
  return bodies;
};

const withBody = (card: StoredCard, bodies: ReadonlyMap<BaseVersion, string>): CardRecord => {
  const content = bodies.get(card.baseVersion);
  if (content === undefined) throw new Error("Missing card body");
  return { ...card, content };
};

export const loadCard = async (
  sql: Sql,
  key: string,
  card: StoredCard,
  previous?: Iterable<CardRecord>,
): Promise<CardRecord> => withBody(card, await loadBodies(sql, key, [card], previous));

export const loadCards = async (
  sql: Sql,
  key: string,
  cards: ReadonlyArray<StoredCard>,
  previous?: Iterable<CardRecord>,
): Promise<ReadonlyArray<CardRecord>> => {
  const bodies = await loadBodies(sql, key, cards, previous);
  return cards.map((card) => withBody(card, bodies));
};

export const saveRevision = async (
  tx: Sql,
  key: string,
  board: BoardFile,
  sha: string,
  author: InstanceId | null,
  message: string,
  at: string,
  card?: StoredCard,
) => {
  await tx`insert into draugh_history(board,sha,is_keyframe,state,delta,author,message,at,card,kind,rev,version)
    values (${key},${sha},true,${JSON.stringify(board)},null,${author},${message},${at},${card?.id ?? null},${card?.kind ?? null},${card?.rev ?? null},${card?.baseVersion ?? null})`;
};

export const saveDelta = async (
  tx: Sql,
  key: string,
  delta: HistoryDelta,
  sha: string,
  author: InstanceId,
  message: string,
  at: string,
  card?: StoredCard,
) => {
  await tx`insert into draugh_history(board,sha,is_keyframe,state,delta,author,message,at,card,kind,rev,version)
    values (${key},${sha},false,null,${JSON.stringify(delta)},${author},${message},${at},${card?.id ?? null},${card?.kind ?? null},${card?.rev ?? null},${card?.baseVersion ?? null})`;
};
