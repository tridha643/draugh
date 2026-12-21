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
  MarkRecord,
  Palette,
  Seq,
  type CardRecord,
} from "../../domain/board.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../../domain/limits.ts";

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
export const decodeBoardFile = Schema.decodeUnknownSync(Schema.fromJsonString(BoardFile));

/** Replay record: the card as committed by `sha`; the body is addressed by its SHA-256 version. */
const IdempotencyEntry = Schema.Struct({ fingerprint: Schema.String, sha: Schema.String, card: StoredCard });
type IdempotencyEntry = typeof IdempotencyEntry.Type;

const IdempotencyFile = Schema.Record(Schema.String, IdempotencyEntry);
export type IdempotencyFile = typeof IdempotencyFile.Type;

export const decodeRetries = Schema.decodeUnknownSync(Schema.fromJsonString(IdempotencyFile));
export const EMPTY_BOARD: BoardFile = { seq: 0, palette: "night", markCounter: 0, cards: [], edges: [], marks: [] };
/** Upserts one idempotency replay record while capping the table to the newest `MAX_IDEMPOTENCY_ENTRIES`. */
export const putIdempotencyEntry = (
  current: IdempotencyFile,
  slot: string,
  entry: IdempotencyEntry,
): IdempotencyFile => {
  const entries = Object.entries(current).filter(([key]) => key !== slot);
  entries.push([slot, entry]);
  return Object.fromEntries(entries.slice(-MAX_IDEMPOTENCY_ENTRIES));
};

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
  await tx`insert into draugh_history(board,sha,state,author,message,at,card,kind,rev,version)
    values (${key},${sha},${JSON.stringify(board)},${author},${message},${at},${card?.id ?? null},${card?.kind ?? null},${card?.rev ?? null},${card?.baseVersion ?? null})`;
};
