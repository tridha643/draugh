import type { RigReadout, RiggingBoxHandle } from "../components/RiggingBox";
import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import { edgeGeometry } from "../engine/edgeGeometry";
import { edgePaths } from "../engine/edgePaths";
import { noteAnchor } from "../engine/notePlacement";
import type { Camera } from "../engine/camera";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import type { DomJournal } from "../engine/gesture";
import { bringToFront, stackRanks } from "../engine/cardMoves";
import { createSnapIndex, type Guide } from "../engine/alignmentGuides";
import { leaderPath } from "../engine/noteLeader";
import { markRef } from "../engine/notes";
import { noteFollower, type DragCarry } from "../engine/noteFollowing";
import { openNoteBoxes, targetLookup } from "../engine/noteTargetBounds";
import { moveEndpoint, editWaypoint } from "../engine/lineHandles";
import { resizeSelection } from "../engine/resizeSelection";
import { rotateSelection } from "../engine/rotateSelection";
import { translateShape } from "../engine/translateSelection";
import { isClosedShape } from "../engine/rigShapes";
import { isWaypoint, type EndpointHandle, type RigHandle } from "../engine/rigHandles";
import { rotatedShapeBounds, inkShapeBounds } from "../engine/inkShapeBounds";
import { resolveBoardInk, type CardAnchorLayout } from "../engine/anchoredInk";
import { lockResizedHeights } from "../engine/sizing";
import { boundFollowers, followLinesShifted, followLinesWithOverrides } from "../engine/followBindings";
import { createSnapTargetIndex, SNAP_RADIUS_PX, type SnapHit, type SnapTargetIndex } from "../engine/snap";
import { isLineInk, snapLineEnds, type LineEnd, type LineInk } from "../engine/lineBindings";
import { snapTargets, targetKey, type SnapTarget } from "../engine/snapTargets";
import type { ActiveInkOverlayHandle } from "../primitives/InkLayer";
import type { Board, Card, Frame, InkShape, Mark } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { carriedKeys, withRig } from "./canvasHelpers";
import {
  collectEdgeBindings,
  planFollow,
  type DragCardBinding,
  type DragEdgeBinding,
  type DragNoteBinding,
  type FollowPlan,
  type Gesture,
  type MoveSession,
  type EdgeElements,
  type PinnedShapeNote,
  type RigPinnedNote,
  inkElementsOf,
  type PendingMove,
  type RigDomBindings,
} from "./gestureTypes";

export function queryCardEl(world: HTMLElement | null, id: string): HTMLElement | null {
  return world?.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryInkEl(world: HTMLElement | null, id: string): SVGElement | null {
  return world?.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryNoteEl(world: HTMLElement | null, id: string): HTMLElement | null {
  return world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryLeaderEl(world: HTMLElement | null, id: string): SVGPathElement | null {
  return world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(id)}"]`) ?? null;
}

export function queryFrameEl(world: HTMLElement | null, id: string): HTMLElement | null {
  return world?.querySelector<HTMLElement>(`.canvas-frame[data-frame-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryEdgeGroupEl(world: HTMLElement | null, id: string): SVGGElement | null {
  return world?.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(id)}"]`) ?? null;
}

export function noteBindingsFor(
  world: HTMLElement | null,
  base: Board,
  carry: DragCarry,
): DragNoteBinding[] {
  const baseTargets = targetLookup(base);
  return base.marks.flatMap((mark) => {
    const ref = markRef(mark);
    const boundsAt =
      ref && mark.note && mark.status !== "resolved"
        ? noteFollower(base, baseTargets, ref, carry)
        : null;
    if (!boundsAt) return [];
    return [{ mark, el: queryNoteEl(world, mark.id), leaderEl: queryLeaderEl(world, mark.id), boundsAt }];
  });
}

export function moveNoteDom(
  journal: DomJournal,
  binding: { readonly el: HTMLElement | null; readonly leaderEl: SVGPathElement | null },
  note: NonNullable<Mark["note"]>,
  box: Bounds,
): void {
  const anchor = noteAnchor(box, note);
  if (binding.el) journal.style(binding.el, "transform", `translate3d(${anchor.x}px, ${anchor.y}px, 0)`);
  if (binding.leaderEl) journal.attr(binding.leaderEl, "d", leaderPath(box, note));
}

export function flushNoteDom(
  journal: DomJournal,
  notes: readonly DragNoteBinding[],
  dx: number,
  dy: number,
): void {
  for (const binding of notes) {
    if (!binding.mark.note) continue;
    moveNoteDom(journal, binding, binding.mark.note, binding.boundsAt(dx, dy));
  }
}

export function writeEdgePaths(
  journal: DomJournal,
  elements: EdgeElements,
  paths: ReturnType<typeof edgePaths>,
): void {
  if (elements.shaftEl) {
    journal.attr(elements.shaftEl, "d", paths.shaft);
    if (paths.dash !== undefined) journal.attr(elements.shaftEl, "stroke-dasharray", String(paths.dash));
  }
  if (elements.arrowEl) journal.attr(elements.arrowEl, "d", paths.head);
  if (elements.midEl) {
    journal.attr(elements.midEl, "cx", String(paths.mid.x));
    journal.attr(elements.midEl, "cy", String(paths.mid.y));
  }
}

export function flushEdgeBindingsDom(
  journal: DomJournal,
  bindings: readonly DragEdgeBinding[],
  zoom: number,
  resolveFrom: (binding: DragEdgeBinding) => Frame,
  resolveTo: (binding: DragEdgeBinding) => Frame,
): void {
  if (bindings.length === 0) return;
  const headSize = 7 / zoom;
  for (const binding of bindings) {
    writeEdgePaths(
      journal,
      binding,
      edgePaths(resolveFrom(binding), resolveTo(binding), binding.edge, headSize),
    );
  }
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
  const carriedInk =
    loneLineId === null ? inkIds : new Set([...inkIds].filter((id) => id !== loneLineId));
  const noteBindings = noteBindingsFor(world, base, {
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

function previewPinnedNotes(
  journal: DomJournal,
  pinnedNotes: readonly PinnedShapeNote[],
  preview: readonly InkShape[],
): void {
  if (pinnedNotes.length === 0) return;
  const previewById = new Map(preview.map((shape) => [shape.id, shape]));
  for (const note of pinnedNotes) {
    if (!note.mark.note) continue;
    const shape = previewById.get(note.shapeId);
    if (shape) moveNoteDom(journal, note, note.mark.note, inkShapeBounds(shape));
  }
}

export function previewFollow(
  journal: DomJournal,
  plan: FollowPlan,
  dx: number,
  dy: number,
  zoom: number,
  activeInk: ActiveInkOverlayHandle | null,
  showSnap: (hits: readonly SnapHit[]) => void,
): void {
  for (let index = 0; index < plan.hiddenEls.length; index++) {
    journal.style(plan.hiddenEls[index]!, "display", "none");
  }
  const preview: InkShape[] =
    plan.followers.length > 0
      ? followLinesShifted(plan.followers, plan.targetIndex.byKey, plan.carried, dx, dy)
      : [];
  if (plan.loneLine) {
    const snapped = snapLineEnds(
      translateShape(plan.loneLine, dx, dy),
      plan.targetIndex,
      SNAP_RADIUS_PX / zoom,
      plan.carried,
    );
    preview.push(snapped.line);
    showSnap(snapped.hits);
  }
  activeInk?.setPreviewShapes(preview);
  previewPinnedNotes(journal, plan.pinnedNotes, preview);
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
      `translate3d(${card.base.x + dx}px, ${card.base.y + dy}px, 0)`,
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

type DragLineEnd = (
  line: LineInk,
  end: LineEnd,
  world: Point,
  shiftKey: boolean,
  targetIndex: SnapTargetIndex,
) => LineInk;

interface RigStep {
  readonly next: Board;
  readonly readout: RigReadout | null;
}

const isLineHandle = (handle: RigHandle): handle is EndpointHandle =>
  handle === "start" || handle === "end" || handle === "mid" || isWaypoint(handle);

function computeLineStep(
  gesture: Extract<Gesture, { kind: "rig" }>,
  handle: EndpointHandle,
  world: Point,
  shiftKey: boolean,
  dragLineEnd: DragLineEnd,
): RigStep | null {
  const base = gesture.base;
  const line = base.ink.find((shape) => gesture.inkIds.has(shape.id));
  if (!line || !isLineInk(line)) return null;
  const bends = handle === "mid" || isWaypoint(handle);
  const moved = gesture.insertPoint
    ? editWaypoint(line, handle, world, true)
    : bends
      ? moveEndpoint(line, handle, world, shiftKey)
      : dragLineEnd(line, handle, world, shiftKey, gesture.dom.targetIndex);
  const next: Board = {
    ...base,
    ink: base.ink.map((shape) => (shape.id === line.id ? moved : shape)),
  };
  const readout: RigReadout | null =
    gesture.insertPoint || bends
      ? null
      : { kind: "angle", rad: Math.atan2(moved.y2 - moved.y1, moved.x2 - moved.x1) };
  return { next, readout };
}

export function computeRigStep(
  gesture: Extract<Gesture, { kind: "rig" }>,
  world: Point,
  move: PendingMove,
  dragLineEnd: DragLineEnd,
): RigStep | null {
  const base = gesture.base;
  if (isLineHandle(gesture.handle)) {
    return computeLineStep(gesture, gesture.handle, world, move.shiftKey, dragLineEnd);
  }
  const selectionInput = {
    cards: base.cards,
    shapes: base.ink,
    selectedCardIds: gesture.cardIds,
    selectedInkIds: gesture.inkIds,
    startPointer: gesture.origin,
    pointer: world,
  };
  if (gesture.handle === "rotate") {
    const rotated = rotateSelection({ ...selectionInput, shiftKey: move.shiftKey });
    return { next: withRig(base, rotated), readout: { kind: "angle", rad: rotated.angle } };
  }
  const resized = resizeSelection({
    ...selectionInput,
    handle: gesture.handle,
    shiftKey: move.shiftKey,
    altKey: move.altKey,
  });
  return {
    next: lockResizedHeights(base, withRig(base, resized), gesture.handle),
    readout: { kind: "size", w: resized.bounds.w, h: resized.bounds.h },
  };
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
