import { Schema } from "effect";
import type { Sql } from "postgres";
import { AgentPrimitive, CanvasFrame, CanvasShape } from "../../domain/canvas-shapes.ts";
import { BaseVersion, CardId, InstanceId, MarkId, Seq } from "../../domain/board-ids.ts";
import { CardKind, CardMeta, HtmlKits } from "../../domain/card-meta.ts";
import { Edge, replaceIncomingEdges } from "../../domain/card-edges.ts";
import { Frame, Palette, type CardRecord } from "../../domain/board.ts";
import { MarkRecord } from "../../domain/mark-record.ts";
import { cardSummary } from "./card-version.ts";

export const KEYFRAME_INTERVAL = 64;

const StoredCard = Schema.Struct({
  id: CardId,
  kind: Schema.Union([CardKind, Schema.Literal("x-post").transform("json")]),
  title: Schema.String,
  frame: Frame,
  // why: older readers and Git imports use the stored baseVersion as the body key.
  baseVersion: BaseVersion,
  writeVersion: Schema.optionalKey(BaseVersion),
  rev: Schema.Int,
  seq: Seq,
  author: InstanceId,
  updatedAt: Schema.String,
  kits: Schema.optionalKey(HtmlKits),
  meta: Schema.optionalKey(CardMeta),
  component: Schema.optionalKey(CardId),
});
export type StoredCard = typeof StoredCard.Type;

export const BoardFile = Schema.Struct({
  seq: Seq,
  palette: Palette,
  markCounter: Schema.Int,
  cards: Schema.Array(StoredCard),
  edges: Schema.Array(Edge),
  marks: Schema.Array(MarkRecord),
  agentPrimitives: Schema.optionalKey(Schema.Array(AgentPrimitive)),
  canvasShapes: Schema.optionalKey(Schema.Array(CanvasShape)),
  canvasFrames: Schema.optionalKey(Schema.Array(CanvasFrame)),
});
export type BoardFile = typeof BoardFile.Type;

export const decodeStoredCard = Schema.decodeUnknownSync(Schema.fromJsonString(StoredCard));
export const decodeEdge = Schema.decodeUnknownSync(Schema.fromJsonString(Edge));
export const decodeMarkRecord = Schema.decodeUnknownSync(Schema.fromJsonString(MarkRecord));
export const decodePalette = Schema.decodeUnknownSync(Palette);
export const decodeBoardFile = Schema.decodeUnknownSync(Schema.fromJsonString(BoardFile));

const IdempotencyEntry = Schema.Struct({ fingerprint: Schema.String, sha: Schema.String, card: StoredCard });

const ReplayedCards = Schema.NonEmptyArray(StoredCard);
export type ReplayedCards = typeof ReplayedCards.Type;

const decodeCardList = Schema.decodeUnknownSync(Schema.fromJsonString(ReplayedCards));
// why: rows written before grids existed hold one card rather than a list.
export const decodeReplayedCards = (json: string) => decodeCardList(json.startsWith("[") ? json : `[${json}]`);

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
  if (!delta.upsertCards && !delta.deleteCardIds) return cards;
  const byId = new Map(cards.map((card) => [card.id, card]));
  for (const card of delta.upsertCards ?? []) {
    byId.delete(card.id);
    byId.set(card.id, card);
  }
  for (const id of delta.deleteCardIds ?? []) byId.delete(id);
  return [...byId.values()];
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

const applyCollectionDelta = <T extends { readonly id: string }>(
  current: ReadonlyArray<T>,
  delta: CollectionDelta<T>,
): ReadonlyArray<T> => {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const id of delta.remove ?? []) byId.delete(id);
  for (const item of delta.upsert ?? []) byId.set(item.id, item);
  if (!delta.order) return [...byId.values()];
  return delta.order.map((id) => {
    const item = byId.get(id);
    if (item === undefined) throw new Error(`Missing item ${id} in history delta order`);
    return item;
  });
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
  bodies = new Map<BaseVersion, string>(),
): Promise<Map<BaseVersion, string>> => {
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
  return { ...cardSummary(card), content };
};

export const loadCard = async (
  sql: Sql,
  key: string,
  card: StoredCard,
  cache?: Map<BaseVersion, string>,
): Promise<CardRecord> => withBody(card, await loadBodies(sql, key, [card], cache));

export const loadCards = async (
  sql: Sql,
  key: string,
  cards: ReadonlyArray<StoredCard>,
  cache?: Map<BaseVersion, string>,
): Promise<ReadonlyArray<CardRecord>> => {
  const bodies = await loadBodies(sql, key, cards, cache);
  return cards.map((card) => withBody(card, bodies));
};
