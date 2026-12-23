import type { MarkRecord } from "./mark-record.ts";
import type { AgentPrimitive, CanvasFrame, CanvasShape } from "./canvas-shapes.ts";
import type { CardId } from "./board-ids.ts";
import type { BoardSummary } from "./board.ts";
import type { Edge } from "./card-edges.ts";
import type { Bounds } from "./geo.ts";
import { enclosingFrames, frameContents } from "./frame-contents.ts";
import { annotationOf, withLegacyCallouts } from "./annotation-parts.ts";
import { shapeBounds } from "./canvas.ts";
import { edgeTargetId, markTargetRef } from "./mark-targets.ts";
import type { Side } from "./placement.ts";
import type { CanvasMutationView } from "./views.ts";
import { type MarkSummaryView, markSummaryView } from "./mark-views.ts";

export interface AnnotationView extends CanvasMutationView {
  readonly annotation: {
    readonly id: string;
    readonly kind: "callout" | "highlight";
    readonly side?: Side;
    readonly shapeIds: ReadonlyArray<string>;
    readonly frameIds: ReadonlyArray<string>;
  };
}

type AnnotatedShape = CanvasShape & { readonly bounds: Bounds };

interface AnnotatedFrame extends CanvasFrame {
  readonly cardIds: ReadonlyArray<CardId>;
  readonly shapeIds: ReadonlyArray<string>;
}

export interface AnnotationsView {
  readonly moreShapes?: number;
  readonly seq: number;
  readonly marks: ReadonlyArray<MarkSummaryView>;
  readonly edges: ReadonlyArray<Edge>;
  readonly shapes: ReadonlyArray<AnnotatedShape>;
  readonly frames: ReadonlyArray<AnnotatedFrame>;
  readonly primitives: ReadonlyArray<AgentPrimitive>;
}

interface AnnotationsFilter {
  readonly cardId?: CardId;
  readonly includeResolved?: boolean;
}

const touchesCard = (shape: CanvasShape, cardId: CardId): boolean =>
  annotationOf(shape)?.cardIds.includes(cardId) === true ||
  shape.cardId === cardId ||
  ("x1" in shape &&
    [shape.startBinding, shape.endBinding].some((b) => b?.targetKind === "card" && b.targetId === cardId));

const touchesEdge = (edge: Edge, cardId: CardId): boolean => edge.from === cardId || edge.to === cardId;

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
  if (!target) return [];
  const enclosing = new Set(enclosingFrames(board.canvasFrames, target.frame));
  return board.canvasFrames.filter((f) => enclosing.has(f) || annotationOf(f)?.cardIds.includes(cardId));
};

const annotatedCanvas = (board: BoardSummary, cardId: CardId | undefined) => {
  const frames = cardId === undefined ? board.canvasFrames : framesAroundCard(board, cardId);
  const ink = withLegacyCallouts(board.canvasShapes);
  const withBounds = (shape: CanvasShape) => ({ ...shape, bounds: shapeBounds(shape) });
  if (frames.length === 0 && cardId !== undefined) {
    return { shapes: ink.filter((s) => touchesCard(s, cardId)).map(withBounds), frames: [] };
  }
  const bounded = ink.map(withBounds);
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
