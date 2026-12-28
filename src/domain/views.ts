import type { MarkRecord } from "./mark-record.ts";
import type { AgentPrimitive, CanvasFrame, CanvasShape } from "./canvas-shapes.ts";
import type { BaseVersion, CardId, InstanceId } from "./board-ids.ts";
import type { BoardSummary, CardRecord, CardSummary, Frame, Palette } from "./board.ts";
import type { CardKind, CardMeta, HtmlKit } from "./card-meta.ts";
import type { Edge } from "./card-edges.ts";
import { PART_TEXT_CAP } from "./limits.ts";
import { type MarkSummaryView, markSummaryView, truncateText } from "./mark-views.ts";

export interface CardDiagnostic {
  readonly kind: "mermaid";
  readonly repaired?: true;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly source: string;
}

export interface CardWriteView {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly title: string;
  readonly url: string;
  readonly baseVersion: BaseVersion;
  readonly rev: number;
  readonly seq: number;
  readonly frame: Frame;
  readonly userFeedback?: ReadonlyArray<MarkSummaryView>;
  readonly diagnostics?: ReadonlyArray<CardDiagnostic>;
}

interface CardListItem {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly title: string;
  readonly url: string;
  readonly frame: Frame;
  readonly baseVersion: BaseVersion;
  readonly rev: number;
  readonly seq: number;
  readonly openMarks: number;
  readonly component?: CardId;
}

export interface BoardListView {
  readonly head: string | null;
  readonly seq: number;
  readonly palette: Palette;
  readonly cards: ReadonlyArray<CardListItem>;
  readonly edges: ReadonlyArray<Edge>;
  readonly openMarks: ReadonlyArray<MarkSummaryView>;
  readonly primitives: ReadonlyArray<AgentPrimitive>;
  readonly ink: ReadonlyArray<CanvasShape>;
  readonly frames: ReadonlyArray<CanvasFrame>;
}

export interface EdgesView {
  readonly edges: ReadonlyArray<Edge>;
  readonly seq: number;
  readonly userFeedback: ReadonlyArray<MarkSummaryView>;
}

export interface CanvasView {
  readonly primitives: ReadonlyArray<AgentPrimitive>;
  readonly seq: number;
  readonly userFeedback: ReadonlyArray<MarkSummaryView>;
}

export interface FocusView {
  readonly focused: true;
  readonly cardId: CardId | null;
  readonly bounds: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

export interface PenView {
  readonly sent: number;
}

export interface CanvasMutationView {
  readonly deletedShapeIds?: ReadonlyArray<string>;
  readonly deletedFrameIds?: ReadonlyArray<string>;
  readonly warnings?: ReadonlyArray<string>;
  readonly ink: ReadonlyArray<CanvasShape>;
  readonly frames: ReadonlyArray<CanvasFrame>;
  readonly seq: number;
  readonly userFeedback: ReadonlyArray<MarkSummaryView>;
}

export interface CardDetailView {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly title: string;
  readonly frame: Frame;
  readonly baseVersion: BaseVersion;
  readonly rev: number;
  readonly seq: number;
  readonly content: string;
  readonly truncated: boolean;
  readonly totalBytes: number;
  readonly rawUrl: string;
  readonly kits?: ReadonlyArray<HtmlKit>;
  readonly meta?: CardMeta;
}

export interface BoardSnapshotSummary {
  readonly sha: string;
  readonly shortSha: string;
  readonly message: string;
  readonly author: InstanceId;
  readonly at: string;
  readonly isHead: boolean;
  readonly card: CardId | null;
}

export interface BoardRestoreView {
  readonly sha: string;
  readonly seq: number;
  readonly restoredFrom: string;
}

interface CardDetailOpts {
  readonly raw?: boolean;
}

const cardUrl = (id: CardId): string => `/v1/cards/${id}`;

export const cardWriteView = (card: CardSummary, userFeedback?: ReadonlyArray<MarkSummaryView>): CardWriteView => {
  const view: CardWriteView = {
    id: card.id,
    kind: card.kind,
    title: card.title,
    url: cardUrl(card.id),
    baseVersion: card.baseVersion,
    rev: card.rev,
    seq: card.seq,
    frame: card.frame,
  };
  return userFeedback === undefined ? view : { ...view, userFeedback };
};

const countOpenMarksByCard = (marks: ReadonlyArray<MarkRecord>): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const mark of marks) {
    const cardId = mark.target.cardId;
    if (mark.status === "open" && cardId !== null) counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
  }
  return counts;
};

const boardListCache = new WeakMap<BoardSummary, BoardListView>();

export const boardListView = (board: BoardSummary): BoardListView => {
  const cached = boardListCache.get(board);
  if (cached !== undefined) return cached;
  const openCounts = countOpenMarksByCard(board.marks);
  const view: BoardListView = {
    head: board.head,
    seq: board.seq,
    palette: board.palette,
    cards: board.cards.map((card) => ({
      id: card.id,
      kind: card.kind,
      title: card.title,
      url: cardUrl(card.id),
      frame: card.frame,
      baseVersion: card.baseVersion,
      rev: card.rev,
      seq: card.seq,
      openMarks: openCounts.get(card.id) ?? 0,
      ...(card.component === undefined ? {} : { component: card.component }),
    })),
    edges: board.edges,
    openMarks: board.marks.filter((mark) => mark.status === "open").map(markSummaryView),
    primitives: board.agentPrimitives,
    ink: board.canvasShapes,
    frames: board.canvasFrames,
  };
  boardListCache.set(board, view);
  return view;
};

const cardDetailCappedCache = new WeakMap<CardRecord, CardDetailView>();
const cardDetailRawCache = new WeakMap<CardRecord, CardDetailView>();

export const mcpCardDetailView = (card: CardRecord, opts: CardDetailOpts): CardDetailView => {
  const isRaw = opts.raw === true;
  const cache = isRaw ? cardDetailRawCache : cardDetailCappedCache;
  const cached = cache.get(card);
  if (cached !== undefined) return cached;
  const truncated = !isRaw && card.content.length > PART_TEXT_CAP;
  const view: CardDetailView = {
    id: card.id,
    kind: card.kind,
    title: card.title,
    frame: card.frame,
    baseVersion: card.baseVersion,
    rev: card.rev,
    seq: card.seq,
    content: truncated ? truncateText(card.content, PART_TEXT_CAP) : card.content,
    truncated,
    totalBytes: Buffer.byteLength(card.content, "utf8"),
    rawUrl: `${cardUrl(card.id)}?raw=1`,
    ...(card.kits === undefined ? {} : { kits: card.kits }),
    ...(card.meta === undefined ? {} : { meta: card.meta }),
  };
  cache.set(card, view);
  return view;
};
