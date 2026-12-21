import type { MarkRecord, MarkTarget, MarkTargetKind, MarkTargetRef } from "./board.ts";

interface Identified {
  readonly id: string;
}

/** Every canvas object a mark can pin to, as held in the board state. */
export interface TargetScene {
  readonly cards: ReadonlyArray<Identified>;
  readonly edges: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  readonly canvasShapes?: ReadonlyArray<Identified>;
  readonly canvasFrames?: ReadonlyArray<Identified>;
  readonly agentPrimitives?: ReadonlyArray<Identified>;
}

/** `edge` ref id of a lineage edge: `<from>-><to>`. */
export const edgeTargetId = (edge: { readonly from: string; readonly to: string }): string =>
  `${edge.from}->${edge.to}`;

const idOf = (item: Identified) => item.id;

/** Unchanged collections cannot lose a target, even when other parts of the scene change. */
const removedIds = <T>(
  before: ReadonlyArray<T> | undefined,
  after: ReadonlyArray<T> | undefined,
  id: (item: T) => string,
) => {
  if (before === after || !before) return;
  const removed = new Set(before.map(id));
  for (const item of after ?? []) removed.delete(id(item));
  return removed;
};

/** The object a mark pins to: its `ref`, else its card, else `null` for a free-floating note. */
export const markTargetRef = (target: MarkTarget): MarkTargetRef | null =>
  target.ref ?? (target.cardId === null ? null : { kind: "card", id: target.cardId });

export const sceneHasTarget = (scene: TargetScene, ref: MarkTargetRef): boolean => {
  if (ref.kind === "edge") return scene.edges.some((edge) => edgeTargetId(edge) === ref.id);
  const items = {
    card: scene.cards,
    shape: scene.canvasShapes,
    frame: scene.canvasFrames,
    primitive: scene.agentPrimitives,
  };
  return items[ref.kind]?.some((item) => item.id === ref.id) ?? false;
};

const freeFloating = (mark: MarkRecord): MarkRecord => ({
  ...mark,
  feedbackSeq: mark.feedbackSeq ?? mark.seq,
  target: { cardId: null, x: mark.anchor.x, y: mark.anchor.y, w: 0, h: 0 },
});

/**
 * Marks pinned to an object that `before` held and `after` dropped, turned into free-floating notes at their
 * world `anchor` so no note points at a deleted object. Marks on objects `before` never held are left alone.
 */
export const detachRemovedTargets = (
  before: TargetScene,
  after: TargetScene,
  marks: ReadonlyArray<MarkRecord>,
): ReadonlyArray<MarkRecord> => {
  const removed = {
    card: removedIds(before.cards, after.cards, idOf),
    shape: removedIds(before.canvasShapes, after.canvasShapes, idOf),
    frame: removedIds(before.canvasFrames, after.canvasFrames, idOf),
    primitive: removedIds(before.agentPrimitives, after.agentPrimitives, idOf),
    edge: removedIds(before.edges, after.edges, edgeTargetId),
  } satisfies Record<MarkTargetKind, ReadonlySet<string> | undefined>;
  return marks.flatMap((mark) => {
    const ref = markTargetRef(mark.target);
    return ref && removed[ref.kind]?.has(ref.id) ? [freeFloating(mark)] : [];
  });
};
