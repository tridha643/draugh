import { Schema } from "effect";
import { AGENT_SCOPES } from "./permissions.ts";
import { HEIGHT_MODES, PALETTES } from "./board-values.ts";
import { Extent, MarkRecord } from "./mark-record.ts";
import { CardId, BaseVersion, Seq, InstanceId } from "./board-ids.ts";
import { CardKind, HtmlKits, CardMeta } from "./card-meta.ts";
import { Edge } from "./card-edges.ts";
import { AgentPrimitive, CanvasShape, CanvasFrame } from "./canvas-shapes.ts";

export const Palette = Schema.Literals(PALETTES);
export type Palette = typeof Palette.Type;

export const SCOPES = [...AGENT_SCOPES, "ingest", "webhooks"] as const;
export const Scope = Schema.Literals(SCOPES);
export type Scope = typeof Scope.Type;

export const HeightMode = Schema.Literals(HEIGHT_MODES);

export const Frame = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  w: Extent,
  h: Extent,
  zIndex: Schema.Int,
  heightMode: Schema.optionalKey(HeightMode),
});
export type Frame = typeof Frame.Type;

export const CardRecord = Schema.Struct({
  id: CardId,
  kind: CardKind,
  title: Schema.String,
  content: Schema.String,
  frame: Frame,
  baseVersion: BaseVersion,
  rev: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1))),
  seq: Seq,
  author: InstanceId,
  updatedAt: Schema.String,
  kits: Schema.optionalKey(HtmlKits),
  meta: Schema.optionalKey(CardMeta),
  component: Schema.optionalKey(CardId),
});
export type CardRecord = typeof CardRecord.Type;

export const BoardState = Schema.Struct({
  head: Schema.NullOr(Schema.String),
  seq: Seq,
  palette: Palette,
  cards: Schema.Array(CardRecord),
  marks: Schema.Array(MarkRecord),
  edges: Schema.Array(Edge),
  agentPrimitives: Schema.Array(AgentPrimitive),
  canvasShapes: Schema.Array(CanvasShape),
  canvasFrames: Schema.Array(CanvasFrame),
});
export type BoardState = typeof BoardState.Type;

type CardSummary = Omit<CardRecord, "content">;

export interface BoardSummary extends Omit<BoardState, "cards"> {
  readonly cards: ReadonlyArray<CardSummary>;
}
