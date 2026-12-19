import { markFeedbackSeq, type MarkRecord, type MarkTarget, type MarkTargetKind, type MarkTargetRef } from "./board.ts";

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

const keyOf = (kind: MarkTargetKind, id: string): string => `${kind}:${id}`;

const keysOf = (kind: MarkTargetKind, items: ReadonlyArray<Identified> | undefined): ReadonlyArray<string> =>
  (items ?? []).map((item) => keyOf(kind, item.id));

const sceneKeys = (scene: TargetScene): ReadonlySet<string> =>
  new Set([
    ...keysOf("card", scene.cards),
    ...keysOf("shape", scene.canvasShapes),
    ...keysOf("frame", scene.canvasFrames),
    ...keysOf("primitive", scene.agentPrimitives),
    ...scene.edges.map((edge) => keyOf("edge", edgeTargetId(edge))),
  ]);

/** The object a mark pins to: its `ref`, else its card, else `null` for a free-floating note. */
export const markTargetRef = (target: MarkTarget): MarkTargetRef | null =>
  target.ref ?? (target.cardId === null ? null : { kind: "card", id: target.cardId });

export const sceneHasTarget = (scene: TargetScene, ref: MarkTargetRef): boolean =>
  sceneKeys(scene).has(keyOf(ref.kind, ref.id));

const freeFloating = (mark: MarkRecord): MarkRecord => ({
  ...mark,
  feedbackSeq: markFeedbackSeq(mark),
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
  const had = sceneKeys(before);
  const kept = sceneKeys(after);
  return marks.flatMap((mark) => {
    const ref = markTargetRef(mark.target);
    if (ref === null) return [];
    const key = keyOf(ref.kind, ref.id);
    return had.has(key) && !kept.has(key) ? [freeFloating(mark)] : [];
  });
};
