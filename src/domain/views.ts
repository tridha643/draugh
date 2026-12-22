import {
  markAuthorKind,
  type AckStatus,
  type AgentPrimitive,
  type AuthorKind,
  type BaseVersion,
  type BoardSummary,
  type CanvasFrame,
  type CanvasShape,
  type CardId,
  type CardKind,
  type CardMeta,
  type CardRecord,
  type Edge,
  type Frame,
  type HtmlKit,
  type InstanceId,
  type LineRange,
  type MarkId,
  type MarkRecord,
  type MarkStatus,
  type MarkTarget,
  type MarkTone,
  type NoteSize,
  type Palette,
  type Point,
} from "./board.ts";
import { enclosingFrames, frameContents, shapeBounds, type Bounds } from "./canvas.ts";
import { edgeTargetId, markTargetRef } from "./mark-targets.ts";
import { MAX_MARK_TEXT, PART_TEXT_CAP } from "./limits.ts";
import type { Side } from "./placement.ts";

export interface MarkReplySummary {
  readonly instance: InstanceId;
  readonly status: AckStatus;
  readonly body: string;
  readonly at: string;
}

export interface MarkSummaryView {
  readonly id: MarkId;
  readonly seq: number;
  readonly status: MarkStatus;
  readonly author: InstanceId;
  /** `agent` for a cobalt agent sticky note, which never lands in any agent's `userFeedback[]`. */
  readonly authorKind: AuthorKind;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly tone?: MarkTone;
  readonly noteSize?: NoteSize;
  readonly target: MarkTarget;
  /** The target card's version when the mark was drawn. */
  readonly cardRev?: number;
  readonly lineRange?: LineRange;
  readonly anchor: Point;
  readonly strokeCount: number;
  readonly shapeCount: number;
  readonly seenBy: Readonly<Record<string, AckStatus>>;
  readonly replyCount: number;
  /** Most recent reply carrying non-empty body text. */
  readonly latestReply?: MarkReplySummary;
  /** Every reply carrying non-empty body text, oldest first: the conversation thread under the sticky note. */
  readonly replies?: ReadonlyArray<MarkReplySummary>;
  readonly cropUrl: string;
  readonly createdAt: string;
  /** When the human last explicitly submitted this mark to an agent (`POST /v1/feedback/submit`). */
  readonly submittedAt?: string | null;
  readonly resolvedAt: string | null;
}

/** `POST /v1/feedback/submit`: one explicit human review handoff batch. */
export interface SubmitFeedbackView {
  readonly seq: number;
  readonly submittedAt: string;
  readonly markIds: ReadonlyArray<MarkId>;
  readonly count: number;
}

/**
 * Non-blocking authoring problem found while rendering a card, e.g. a ```` ```mermaid ```` fence Pele cannot
 * parse. `line` / `column` are 1-based inside the fence (0 when Pele cannot place it); `source` echoes the fence.
 */
export interface CardDiagnostic {
  readonly kind: "mermaid";
  /** The renderer recovered without changing the stored source. */
  readonly repaired?: true;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly source: string;
}

/** Returned by every card mutation; never echoes the uploaded body back into agent context. */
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
  /** Present on `write_card` only when the card rendered with problems; the write itself always lands. */
  readonly diagnostics?: ReadonlyArray<CardDiagnostic>;
}

export interface CardListItem {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly title: string;
  readonly url: string;
  readonly frame: Frame;
  readonly baseVersion: BaseVersion;
  readonly rev: number;
  readonly seq: number;
  readonly openMarks: number;
}

export interface BoardListView {
  readonly head: string | null;
  readonly seq: number;
  readonly palette: Palette;
  readonly cards: ReadonlyArray<CardListItem>;
  readonly edges: ReadonlyArray<Edge>;
  readonly openMarks: ReadonlyArray<MarkSummaryView>;
  /** Agent canvas primitives from `canvas_draw`, drawn in cobalt over the board. */
  readonly primitives: ReadonlyArray<AgentPrimitive>;
  /** Human canvas shapes (pen, boxes, arrows, text) from the web UI. */
  readonly ink: ReadonlyArray<CanvasShape>;
  /** Human-named grouping frames from the web UI. */
  readonly frames: ReadonlyArray<CanvasFrame>;
}

/** `connect_cards` result: every lineage edge after the change. */
export interface EdgesView {
  readonly edges: ReadonlyArray<Edge>;
  readonly seq: number;
  readonly userFeedback: ReadonlyArray<MarkSummaryView>;
}

/** `canvas_draw` result: every agent primitive after the change. */
export interface CanvasView {
  readonly primitives: ReadonlyArray<AgentPrimitive>;
  readonly seq: number;
  readonly userFeedback: ReadonlyArray<MarkSummaryView>;
}

/** `focus_viewport` result: what connected browsers were asked to frame. */
export interface FocusView {
  readonly focused: true;
  readonly cardId: CardId | null;
  readonly bounds: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

/** Full canvas by default. With changesOnly, ink and frames are the changed records. */
export interface CanvasMutationView {
  readonly deletedShapeIds?: ReadonlyArray<string>;
  readonly deletedFrameIds?: ReadonlyArray<string>;
  readonly warnings?: ReadonlyArray<string>;
  readonly ink: ReadonlyArray<CanvasShape>;
  readonly frames: ReadonlyArray<CanvasFrame>;
  readonly seq: number;
  readonly userFeedback: ReadonlyArray<MarkSummaryView>;
}

/** `add_callout` / `add_highlight` result: the whole canvas plus the ids of the parts this annotation laid out. */
export interface AnnotationView extends CanvasMutationView {
  readonly annotation: {
    readonly id: string;
    readonly kind: "callout" | "highlight";
    /** Side of the target a callout landed on. */
    readonly side?: Side;
    readonly shapeIds: ReadonlyArray<string>;
    readonly frameIds: ReadonlyArray<string>;
  };
}

/** A canvas shape plus its unrotated world `bounds`. */
export type AnnotatedShape = CanvasShape & { readonly bounds: Bounds };

/** A grouping frame plus the cards and shapes whose centers lie inside it. */
export interface AnnotatedFrame extends CanvasFrame {
  readonly cardIds: ReadonlyArray<CardId>;
  readonly shapeIds: ReadonlyArray<string>;
}

/** `read_annotations`: every mark, lineage edge, canvas shape, frame, and agent primitive, laid out spatially. */
export interface AnnotationsView {
  readonly moreShapes?: number;
  readonly seq: number;
  readonly marks: ReadonlyArray<MarkSummaryView>;
  readonly edges: ReadonlyArray<Edge>;
  readonly shapes: ReadonlyArray<AnnotatedShape>;
  readonly frames: ReadonlyArray<AnnotatedFrame>;
  readonly primitives: ReadonlyArray<AgentPrimitive>;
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

/** One board snapshot in the Activity drawer (`GET /v1/board/history`), newest first. */
export interface BoardSnapshotSummary {
  readonly sha: string;
  readonly shortSha: string;
  readonly message: string;
  readonly author: InstanceId;
  readonly at: string;
  readonly isHead: boolean;
}

/** `POST /v1/board/restore` result: the forward commit that brought `restoredFrom` back. */
export interface BoardRestoreView {
  readonly sha: string;
  readonly seq: number;
  readonly restoredFrom: string;
}

export interface CardDetailOpts {
  readonly raw?: boolean;
}

const cardUrl = (id: CardId): string => `/v1/cards/${id}`;

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

/** Cuts at `cap` UTF-16 units without splitting a surrogate pair. */
const truncateText = (text: string, cap: number): string => {
  if (text.length <= cap) return text;
  const end = isHighSurrogate(text.charCodeAt(cap - 1)) ? cap - 1 : cap;
  return text.slice(0, end);
};

const EMPTY_SEEN_BY: Readonly<Record<string, AckStatus>> = {};

const latestAckByInstance = (mark: MarkRecord): Readonly<Record<string, AckStatus>> =>
  mark.replies.length === 0
    ? EMPTY_SEEN_BY
    : Object.fromEntries(mark.replies.map((reply) => [reply.instance, reply.status]));

const repliesOf = (mark: MarkRecord): ReadonlyArray<MarkReplySummary> =>
  mark.replies.flatMap((reply) =>
    reply.body === null || reply.body.trim() === ""
      ? []
      : [
          {
            instance: reply.instance,
            status: reply.status,
            body: truncateText(reply.body, MAX_MARK_TEXT),
            at: reply.at,
          },
        ],
  );

export const markSummaryView = (mark: MarkRecord): MarkSummaryView => {
  const textTruncated = mark.text.length > MAX_MARK_TEXT;
  const replies = repliesOf(mark);
  const latestReply = replies.at(-1);
  return {
    id: mark.id,
    seq: mark.seq,
    status: mark.status,
    author: mark.author,
    authorKind: markAuthorKind(mark),
    text: truncateText(mark.text, MAX_MARK_TEXT),
    textTruncated,
    ...(mark.tone === undefined ? {} : { tone: mark.tone }),
    ...(mark.noteSize === undefined ? {} : { noteSize: mark.noteSize }),
    target: mark.target,
    ...(mark.cardRev === undefined ? {} : { cardRev: mark.cardRev }),
    ...(mark.lineRange === undefined ? {} : { lineRange: mark.lineRange }),
    anchor: mark.anchor,
    strokeCount: mark.strokes.length,
    shapeCount: mark.shapes.length,
    seenBy: latestAckByInstance(mark),
    replyCount: mark.replies.length,
    ...(latestReply === undefined ? {} : { latestReply, replies }),
    cropUrl: `/v1/marks/${mark.id}/crop.png`,
    createdAt: mark.createdAt,
    ...(mark.submittedAt === undefined ? {} : { submittedAt: mark.submittedAt }),
    resolvedAt: mark.resolvedAt,
  };
};

export const cardWriteView = (card: CardRecord, userFeedback?: ReadonlyArray<MarkSummaryView>): CardWriteView => {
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

/** Board metadata for `board_snapshot`; card bodies stay out because `/s/:id` serves its own bytes. */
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

export interface AnnotationsFilter {
  readonly cardId?: CardId;
  readonly includeResolved?: boolean;
}

const touchesCard = (shape: CanvasShape, cardId: CardId): boolean =>
  shape.cardId === cardId ||
  ("x1" in shape &&
    [shape.startBinding, shape.endBinding].some((b) => b?.targetKind === "card" && b.targetId === cardId));

const touchesEdge = (edge: Edge, cardId: CardId): boolean => edge.from === cardId || edge.to === cardId;

/** Precomputed target keys around `cardId` (the card itself, touching edges, and touching shapes). */
const cardAroundTargets = (
  cardId: CardId,
  edges: ReadonlyArray<Edge>,
  shapes: ReadonlyArray<AnnotatedShape>,
): ReadonlySet<string> => {
  const targets = new Set<string>([`card:${cardId}`]);
  for (const edge of edges) targets.add(`edge:${edgeTargetId(edge)}`);
  for (const shape of shapes) targets.add(`shape:${shape.id}`);
  return targets;
};

/** Marks pinned to `cardId`, to an edge touching it, or to a shape on or bound to it, in O(M + E + S). */
const marksAroundCard = (
  marks: ReadonlyArray<MarkRecord>,
  cardId: CardId,
  edges: ReadonlyArray<Edge>,
  shapes: ReadonlyArray<AnnotatedShape>,
): ReadonlyArray<MarkRecord> => {
  const targets = cardAroundTargets(cardId, edges, shapes);
  return marks.filter((mark) => {
    const ref = markTargetRef(mark.target);
    return ref !== null && targets.has(`${ref.kind}:${ref.id}`);
  });
};

const MAX_ANNOTATIONS_CACHE_KEYS = 32;
const openAnnotationsCache = new WeakMap<BoardSummary, Map<CardId | undefined, AnnotationsView>>();
const resolvedAnnotationsCache = new WeakMap<BoardSummary, Map<CardId | undefined, AnnotationsView>>();

const framesAroundCard = (board: BoardSummary, cardId: CardId) => {
  const target = board.cards.find((c) => c.id === cardId);
  return target ? enclosingFrames(board.canvasFrames, target.frame) : [];
};

const annotatedCanvas = (board: BoardSummary, cardId: CardId | undefined) => {
  const frames = cardId === undefined ? board.canvasFrames : framesAroundCard(board, cardId);
  const withBounds = (shape: CanvasShape) => ({ ...shape, bounds: shapeBounds(shape) });
  if (frames.length === 0 && cardId !== undefined) {
    return { shapes: board.canvasShapes.filter((s) => touchesCard(s, cardId)).map(withBounds), frames: [] };
  }
  const bounded = board.canvasShapes.map(withBounds);
  const shapes = cardId === undefined ? bounded : bounded.filter((s) => touchesCard(s, cardId));
  return { shapes, frames: frameContents(frames, board.cards, bounded) };
};

const computeAnnotationsView = (
  board: BoardSummary,
  cardId: CardId | undefined,
  includeResolved: boolean | undefined,
): AnnotationsView => {
  const scopedMarks = includeResolved === true ? board.marks : board.marks.filter((m) => m.status === "open");
  const edges = cardId === undefined ? board.edges : board.edges.filter((e) => touchesEdge(e, cardId));
  const { shapes, frames } = annotatedCanvas(board, cardId);
  const marks = cardId === undefined ? scopedMarks : marksAroundCard(scopedMarks, cardId, edges, shapes);
  return {
    seq: board.seq,
    marks: marks.map(markSummaryView),
    edges,
    shapes,
    frames,
    primitives: board.agentPrimitives,
  };
};

/**
 * With `cardId`: marks pinned to it or to an edge or shape around it, edges touching it, shapes on or bound to
 * it, and frames around it. Agent primitives stay unfiltered.
 */
export const annotationsView = (
  board: BoardSummary,
  { cardId, includeResolved }: AnnotationsFilter,
): AnnotationsView => {
  const cache = includeResolved === true ? resolvedAnnotationsCache : openAnnotationsCache;
  let byCard = cache.get(board);
  const cached = byCard?.get(cardId);
  if (cached !== undefined) return cached;
  const view = computeAnnotationsView(board, cardId, includeResolved);
  if (byCard === undefined) {
    byCard = new Map();
    cache.set(board, byCard);
  }
  if (byCard.size !== MAX_ANNOTATIONS_CACHE_KEYS) byCard.set(cardId, view);
  return view;
};

const cardDetailCappedCache = new WeakMap<CardRecord, CardDetailView>();
const cardDetailRawCache = new WeakMap<CardRecord, CardDetailView>();

/** `read_card` projection: caps content at `PART_TEXT_CAP` chars unless `raw: true`. */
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

const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

/** Escapes text for HTML element content and quoted attribute values. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES.get(ch) ?? ch);
