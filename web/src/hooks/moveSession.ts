import type { RiggingBoxHandle, SelectionOverlayHandle } from "./canvasHandles";
import { createSnapIndex, type Guide, type SnapIndex } from "../engine/alignmentGuides";
import { resolveBoardInk, type CardAnchorLayout } from "../engine/anchoredInk";
import type { Camera } from "../engine/camera";
import { bringToFront, stackRanks } from "../engine/cardMoves";
import type { DomJournal } from "../engine/gesture";
import { rotatedShapeBounds } from "../engine/inkShapeBounds";
import { isLineInk } from "../engine/lineBindings";
import { openNoteBoxes, targetLookup } from "../engine/noteTargetBounds";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { isClosedShape } from "../engine/rigShapes";
import type { SnapHit } from "../engine/snap";
import type { ActiveInkOverlayHandle } from "../primitives/ActiveInkOverlay";
import type { Board, Frame, InkShape } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { queryCardEl, queryInkEl } from "./canvasElements";
import { carriedKeys } from "./carriedItems";
import { collectEdgeBindings, flushEdgeBindingsDom, type DragEdgeBinding } from "./dragEdges";
import { planFollow, previewFollow, type FollowPlan } from "./dragFollowers";
import { flushNoteDom, noteBindingsFor, type DragNoteBinding } from "./dragNotes";

export interface DragCardBinding {
  readonly id: string;
  readonly el: HTMLElement;
  readonly base: Frame;
}

export interface MoveSession {
  readonly base: Board;
  readonly movingBounds: Bounds;
  readonly snapIndex: SnapIndex;
  readonly cards: DragCardBinding[];
  readonly notes: DragNoteBinding[];
  readonly edges: DragEdgeBinding[];
  readonly ink: SVGElement[];
  readonly carryRig: boolean;
  readonly follow: FollowPlan | null;
}

export interface CreateMoveSessionInput {
  readonly world: HTMLElement | null;
  readonly journal: DomJournal;
  readonly present: Board;
  readonly anchorLayouts: ReadonlyMap<string, CardAnchorLayout>;
  readonly cardIds: ReadonlySet<string>;
  readonly inkIds?: ReadonlySet<string>;
  readonly carryRig?: boolean;
  readonly follow?: boolean;
}

function loneLineOf(base: Board, cardIds: ReadonlySet<string>, inkIds: ReadonlySet<string>): string | null {
  if (cardIds.size !== 0 || inkIds.size !== 1) return null;
  return base.ink.find((shape) => inkIds.has(shape.id) && isLineInk(shape))?.id ?? null;
}

const isSnapOutline = (shape: InkShape): boolean =>
  isClosedShape(shape) || (shape.kind === "text" && shape.text.trim().length > 0);

function snapTargetFrames(
  base: Board,
  visualInk: readonly InkShape[],
  cardIds: ReadonlySet<string>,
  inkIds: ReadonlySet<string>,
): Bounds[] {
  const targets: Bounds[] = [];
  for (const card of base.cards) if (!cardIds.has(card.id)) targets.push(card.frame);
  for (const frame of base.frames) targets.push(frame);
  for (const shape of visualInk) {
    if (!inkIds.has(shape.id) && isSnapOutline(shape)) targets.push(rotatedShapeBounds(shape));
  }
  for (const note of openNoteBoxes(base.marks, targetLookup(base))) targets.push(note.box);
  return targets;
}

function cardInkGroups(world: HTMLElement, base: Board, cardIds: ReadonlySet<string>): Map<string, SVGElement> {
  const groups = new Map<string, SVGElement>();
  for (const card of base.cards) {
    if (!cardIds.has(card.id)) continue;
    const group = world.querySelector<SVGElement>(`[data-card-ink-group="${CSS.escape(card.id)}"]`);
    if (group) groups.set(card.id, group);
  }
  return groups;
}

const ridesCardGroup = (shape: InkShape, groups: ReadonlyMap<string, SVGElement>): boolean =>
  !!shape.cardId && !!shape.sectionAnchor && groups.has(shape.cardId);

function bindMovingCards(
  world: HTMLElement,
  journal: DomJournal,
  base: Board,
  cardIds: ReadonlySet<string>,
): DragCardBinding[] {
  const raisedRanks = stackRanks(base.cards);
  const bindings: DragCardBinding[] = [];
  for (const card of base.cards) {
    if (!cardIds.has(card.id)) continue;
    const element = queryCardEl(world, card.id);
    if (!element) continue;
    const rank = raisedRanks.get(card.id);
    if (rank !== undefined) journal.style(element, "z-index", String(rank));
    journal.style(element, "will-change", "transform");
    bindings.push({ id: card.id, el: element, base: card.frame });
  }
  return bindings;
}

export function createMoveSession(input: CreateMoveSessionInput): MoveSession | null {
  const {
    world,
    journal,
    present,
    anchorLayouts,
    cardIds,
    inkIds = new Set(),
    carryRig = false,
    follow = true,
  } = input;
  if (!world) return null;
  const base = bringToFront(present, cardIds);
  const loneLineId = loneLineOf(base, cardIds, inkIds);
  const visualInk = resolveBoardInk(base.ink, base.cards, anchorLayouts, base.frames).ink;

  const movingInk = visualInk.filter((shape) => inkIds.has(shape.id));
  const groups = cardInkGroups(world, base, cardIds);
  const inkEls = [
    ...groups.values(),
    ...movingInk
      .filter((shape) => shape.id !== loneLineId && !ridesCardGroup(shape, groups))
      .flatMap((shape) => queryInkEl(world, shape.id) ?? []),
  ];
  const movingFrames = [
    ...base.cards.filter((card) => cardIds.has(card.id)).map((card) => card.frame),
    ...movingInk.map((shape) => rotatedShapeBounds(shape)),
  ];
  const targetFrames = snapTargetFrames(base, visualInk, cardIds, inkIds);
  const movingBounds = unionBoundsOrNull(movingFrames);
  if (!movingBounds) return null;

  const cardBindings = bindMovingCards(world, journal, base, cardIds);
  const carriedInk = new Set(inkIds);
  for (const shape of visualInk) if (ridesCardGroup(shape, groups)) carriedInk.add(shape.id);
  if (loneLineId) carriedInk.delete(loneLineId);
  const noteBindings = noteBindingsFor(world, { ...base, ink: visualInk }, {
    cards: cardIds,
    ink: carriedInk,
    frames: new Set(),
  });
  const frameMap = new Map<string, Frame>(base.cards.map((card) => [card.id, card.frame]));
  const edgeBindings = collectEdgeBindings(world, base.edges, cardIds, frameMap);
  const followPlan = follow
    ? planFollow(
        world,
        base,
        carriedKeys(cardIds, inkIds),
        loneLineId === null ? inkIds : new Set(),
        loneLineId,
      )
    : null;

  return {
    base,
    movingBounds,
    snapIndex: createSnapIndex(targetFrames),
    cards: cardBindings,
    notes: noteBindings,
    edges: edgeBindings,
    ink: inkEls,
    carryRig,
    follow: followPlan,
  };
}

export interface FlushDragDomContext {
  readonly journal: DomJournal;
  readonly camera: Camera;
  readonly activeInk: ActiveInkOverlayHandle | null;
  readonly rig: RiggingBoxHandle | null;
  readonly selectionOverlay: SelectionOverlayHandle | null;
  readonly showSnap: (hits: readonly SnapHit[]) => void;
}

export function flushDragDom(
  ctx: FlushDragDomContext,
  session: MoveSession,
  dx: number,
  dy: number,
  guides: readonly Guide[],
): void {
  const { journal, camera, activeInk, rig, selectionOverlay, showSnap } = ctx;
  for (const card of session.cards) {
    journal.style(
      card.el,
      "transform",
      `translate(${card.base.x + dx}px, ${card.base.y + dy}px)`,
    );
  }
  flushNoteDom(journal, session.notes, dx, dy);
  flushEdgeBindingsDom(
    journal,
    session.edges,
    camera.z,
    (binding) =>
      binding.fromMoved
        ? { ...binding.fromBase, x: binding.fromBase.x + dx, y: binding.fromBase.y + dy }
        : binding.fromBase,
    (binding) =>
      binding.toMoved
        ? { ...binding.toBase, x: binding.toBase.x + dx, y: binding.toBase.y + dy }
        : binding.toBase,
  );
  const shift = `translate(${dx}px, ${dy}px)`;
  for (const inkEl of session.ink) journal.style(inkEl, "transform", shift);
  if (session.carryRig) rig?.setDragOffset(dx, dy, true);
  selectionOverlay?.setGuides(guides);
  if (session.follow) previewFollow(journal, session.follow, dx, dy, camera.z, activeInk, showSnap);
}
