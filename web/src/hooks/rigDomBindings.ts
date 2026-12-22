import { edgeGeometry } from "../engine/edgeGeometry";
import { boundFollowers, followLinesWithOverrides } from "../engine/followBindings";
import type { DomJournal } from "../engine/gesture";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { isLineInk, type LineInk } from "../engine/lineBindings";
import { markRef } from "../engine/notes";
import { isClosedShape } from "../engine/rigShapes";
import { createSnapTargetIndex, type SnapTargetIndex } from "../engine/snap";
import { snapTargets, targetKey, type SnapTarget } from "../engine/snapTargets";
import type { Board, Card, Frame, InkShape, Mark } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { inkElementsOf, queryCardEl, queryLeaderEl, queryNoteEl } from "./canvasElements";
import { carriedKeys } from "./carriedItems";
import { collectEdgeBindings, type DragEdgeBinding } from "./dragEdges";
import { moveNoteDom } from "./dragNotes";

export interface RigPinnedNote {
  readonly mark: Mark;
  readonly ref: NonNullable<ReturnType<typeof markRef>>;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
}

export interface RigDomBindings {
  readonly targetIndex: SnapTargetIndex;
  readonly cardEls: ReadonlyMap<string, HTMLElement>;
  readonly edgeBindings: readonly DragEdgeBinding[];
  readonly followers: readonly LineInk[];
  readonly hiddenInkEls: readonly SVGElement[];
  readonly pinnedNotes: readonly RigPinnedNote[];
}

function rigPinnedNotes(
  worldEl: HTMLElement | null,
  marks: readonly Mark[],
  affectedIds: Partial<Record<RigPinnedNote["ref"]["kind"], ReadonlySet<string>>>,
): RigPinnedNote[] {
  const pinned: RigPinnedNote[] = [];
  for (const mark of marks) {
    if (!mark.note || mark.status === "resolved") continue;
    const ref = markRef(mark);
    if (!ref) continue;
    if (!affectedIds[ref.kind]?.has(ref.id)) continue;
    pinned.push({
      mark,
      ref,
      el: queryNoteEl(worldEl, mark.id),
      leaderEl: queryLeaderEl(worldEl, mark.id),
    });
  }
  return pinned;
}

export function buildRigDomBindings(
  worldEl: HTMLElement | null,
  present: Board,
  cardIds: ReadonlySet<string>,
  inkIds: ReadonlySet<string>,
): RigDomBindings {
  const targetIndex = createSnapTargetIndex(snapTargets(present));
  const cardEls = new Map<string, HTMLElement>();
  const baseFrameMap = new Map<string, Frame>();
  for (const card of present.cards) {
    baseFrameMap.set(card.id, card.frame);
    if (cardIds.has(card.id)) {
      const element = queryCardEl(worldEl, card.id);
      if (element) cardEls.set(card.id, element);
    }
  }
  const edgeBindings = collectEdgeBindings(worldEl, present.edges, cardIds, baseFrameMap);
  const carried = carriedKeys(cardIds, inkIds);
  const followerIds = new Set(boundFollowers(present.ink, carried, inkIds));
  const followers = present.ink.filter(
    (shape): shape is LineInk => followerIds.has(shape.id) && isLineInk(shape),
  );
  const previewIds = new Set([...inkIds, ...followerIds]);
  const hiddenInkEls = inkElementsOf(worldEl, previewIds);
  const affectedEdgeIds = new Set(edgeBindings.map((binding) => binding.edge.id));
  const pinnedNotes = rigPinnedNotes(worldEl, present.marks, {
    card: cardIds,
    shape: previewIds,
    edge: affectedEdgeIds,
  });
  return { targetIndex, cardEls, edgeBindings, followers, hiddenInkEls, pinnedNotes };
}

export function computeRigFollowers(
  dom: RigDomBindings,
  nextSelectedCards: readonly Card[],
  nextSelectedShapes: readonly InkShape[],
): LineInk[] {
  if (dom.followers.length === 0) return [];
  const overrides = new Map<string, SnapTarget>();
  for (const card of nextSelectedCards) {
    overrides.set(targetKey("card", card.id), {
      kind: "card",
      id: card.id,
      bounds: card.frame,
      rotation: 0,
      outline: "rect",
    });
  }
  for (const shape of nextSelectedShapes) {
    if (isClosedShape(shape)) {
      overrides.set(targetKey("shape", shape.id), {
        kind: "shape",
        id: shape.id,
        bounds: inkShapeBounds(shape),
        rotation: shape.rotation ?? 0,
        outline: shape.kind,
      });
    } else if (shape.kind === "text" && shape.text.trim().length > 0) {
      overrides.set(targetKey("shape", shape.id), {
        kind: "shape",
        id: shape.id,
        bounds: inkShapeBounds(shape),
        rotation: shape.rotation ?? 0,
        outline: "rect",
      });
    }
  }
  return followLinesWithOverrides(dom.followers, dom.targetIndex.byKey, overrides);
}

export function movedEdgeStart(binding: DragEdgeBinding, movedFrames: ReadonlyMap<string, Frame>): Frame {
  return binding.fromMoved ? (movedFrames.get(binding.edge.from) ?? binding.fromBase) : binding.fromBase;
}

export function movedEdgeEnd(binding: DragEdgeBinding, movedFrames: ReadonlyMap<string, Frame>): Frame {
  return binding.toMoved ? (movedFrames.get(binding.edge.to) ?? binding.toBase) : binding.toBase;
}

function rigNoteBox(
  dom: RigDomBindings,
  ref: RigPinnedNote["ref"],
  movedCardFrames: ReadonlyMap<string, Frame>,
  shapeById: ReadonlyMap<string, InkShape>,
): Bounds | null {
  if (ref.kind === "card") return movedCardFrames.get(ref.id) ?? null;
  if (ref.kind === "shape") {
    const shape = shapeById.get(ref.id);
    return shape ? inkShapeBounds(shape) : null;
  }
  if (ref.kind !== "edge") return null;
  const binding = dom.edgeBindings.find((candidate) => candidate.edge.id === ref.id);
  if (!binding) return null;
  const { mid } = edgeGeometry(
    movedEdgeStart(binding, movedCardFrames),
    movedEdgeEnd(binding, movedCardFrames),
    binding.edge,
  );
  return { x: mid.x, y: mid.y, w: 0, h: 0 };
}

export function flushRigPinnedNotes(
  dom: RigDomBindings,
  movedCardFrames: ReadonlyMap<string, Frame>,
  nextSelectedShapes: readonly InkShape[],
  updatedFollowers: readonly LineInk[],
  journal: DomJournal,
): void {
  if (dom.pinnedNotes.length === 0) return;
  const shapeById = new Map<string, InkShape>();
  for (const shape of nextSelectedShapes) shapeById.set(shape.id, shape);
  for (const shape of updatedFollowers) shapeById.set(shape.id, shape);
  for (const note of dom.pinnedNotes) {
    if (!note.mark.note) continue;
    const box = rigNoteBox(dom, note.ref, movedCardFrames, shapeById);
    if (box) moveNoteDom(journal, note, note.mark.note, box);
  }
}
