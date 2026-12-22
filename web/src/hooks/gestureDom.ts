import type { RigReadout, RiggingBoxHandle } from "../components/RiggingBox";
import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import { edgeGeometry, edgePaths, noteAnchor } from "../engine/bindings";
import { type Camera, unionBoundsOrNull } from "../engine/camera";
import type { DomJournal } from "../engine/gesture";
import { bringToFront, createSnapIndex, stackRanks, type Guide } from "../engine/interaction";
import {
  leaderPath,
  markRef,
  noteFollower,
  openNoteBoxes,
  targetLookup,
  type DragCarry,
} from "../engine/notes";
import {
  moveEndpoint,
  editWaypoint,
  resizeSelection,
  rotateSelection,
  translateShape,
} from "../engine/rigging";
import { isClosedShape, isWaypoint, rotatedShapeBounds, inkShapeBounds } from "../engine/riggingGeometry";
import { resolveBoardInk, type CardAnchorLayout } from "../engine/sectionAnchor";
import { lockResizedHeights } from "../engine/sizing";
import {
  boundFollowers,
  createSnapTargetIndex,
  followLinesShifted,
  followLinesWithOverrides,
  isLineInk,
  SNAP_RADIUS_PX,
  snapLineEnds,
  snapTargets,
  targetKey,
  type LineEnd,
  type LineInk,
  type SnapHit,
  type SnapTarget,
  type SnapTargetIndex,
} from "../engine/snap";
import type { ActiveInkOverlayHandle } from "../primitives/InkLayer";
import type { Board, Card, Frame, InkShape } from "../types";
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
  type PendingMove,
  type RigDomBindings,
} from "./gestureTypes";

/** Shared DOM lookups inside `.world` so every gesture & layout effect uses one selector definition. */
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

/** DOM bindings of every open note pinned to an object `carry` moves (or to an edge whose endpoint card it moves). */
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

/** Mid-drag fast path: pinned notes and their dashed leaders ride their object without a React render. */
export function flushNoteDom(
  journal: DomJournal,
  notes: readonly DragNoteBinding[],
  dx: number,
  dy: number,
): void {
  for (const binding of notes) {
    if (!binding.mark.note) continue;
    const box = binding.boundsAt(dx, dy);
    const anchor = noteAnchor(box, binding.mark.note);
    if (binding.el) {
      journal.style(binding.el, "transform", `translate3d(${anchor.x}px, ${anchor.y}px, 0)`);
    }
    if (binding.leaderEl) journal.attr(binding.leaderEl, "d", leaderPath(box, binding.mark.note));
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
    const paths = edgePaths(resolveFrom(binding), resolveTo(binding), binding.edge, headSize);
    if (binding.shaftEl) {
      journal.attr(binding.shaftEl, "d", paths.shaft);
      if (paths.dash !== undefined) journal.attr(binding.shaftEl, "stroke-dasharray", String(paths.dash));
    }
    if (binding.arrowEl) journal.attr(binding.arrowEl, "d", paths.head);
    if (binding.midEl) {
      journal.attr(binding.midEl, "cx", String(paths.mid.x));
      journal.attr(binding.midEl, "cy", String(paths.mid.y));
    }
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

/** A lone line renders through the draft instead of a CSS transform, so its ends can magnet-snap mid-drag. */
function loneLineOf(base: Board, cardIds: ReadonlySet<string>, inkIds: ReadonlySet<string>): string | null {
  if (cardIds.size !== 0 || inkIds.size !== 1) return null;
  return base.ink.find((shape) => inkIds.has(shape.id) && isLineInk(shape))?.id ?? null;
}

/** Closed shapes and non-empty text are snap targets; open lines and blank text are not. */
const isSnapOutline = (shape: InkShape): boolean =>
  isClosedShape(shape) || (shape.kind === "text" && shape.text.trim().length > 0);

/** What a drag snaps to: every card, frame, outlined shape and open note box that stays put. */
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

/** Each moving card's group of section-anchored ink, keyed by card id. */
function cardInkGroups(world: HTMLElement, base: Board, cardIds: ReadonlySet<string>): Map<string, SVGElement> {
  const groups = new Map<string, SVGElement>();
  for (const card of base.cards) {
    if (!cardIds.has(card.id)) continue;
    const group = world.querySelector<SVGElement>(`[data-card-ink-group="${CSS.escape(card.id)}"]`);
    if (group) groups.set(card.id, group);
  }
  return groups;
}

/** A moving shape rides its card's ink group when it is section-anchored to a carried card. */
const ridesCardGroup = (shape: InkShape, groups: ReadonlyMap<string, SVGElement>): boolean =>
  !!shape.cardId && !!shape.sectionAnchor && groups.has(shape.cardId);

/** Raises each moving card that has an element and readies it for transforms. */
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

/** Imperative preview of bound arrows following a drag (and of a lone line's magnet-snapped ends): 0 setDraft renders. */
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
  if (plan.pinnedNotes.length === 0) return;
  const previewById = new Map(preview.map((shape) => [shape.id, shape]));
  for (const note of plan.pinnedNotes) {
    if (!note.mark.note) continue;
    const shape = previewById.get(note.shapeId);
    if (!shape) continue;
    const box = inkShapeBounds(shape);
    const anchor = noteAnchor(box, note.mark.note);
    if (note.el) {
      journal.style(note.el, "transform", `translate3d(${anchor.x}px, ${anchor.y}px, 0)`);
    }
    if (note.leaderEl) journal.attr(note.leaderEl, "d", leaderPath(box, note.mark.note));
  }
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
  const hiddenInkEls: SVGElement[] = [];
  for (const id of previewIds) {
    const element = queryInkEl(worldEl, id);
    if (element) hiddenInkEls.push(element);
  }
  const affectedEdgeIds = new Set(edgeBindings.map((binding) => binding.edge.id));
  const pinnedNotes: RigDomBindings["pinnedNotes"][number][] = [];
  for (const mark of present.marks) {
    if (!mark.note || mark.status === "resolved") continue;
    const ref = markRef(mark);
    if (!ref) continue;
    const isAffected =
      (ref.kind === "card" && cardIds.has(ref.id)) ||
      (ref.kind === "shape" && previewIds.has(ref.id)) ||
      (ref.kind === "edge" && affectedEdgeIds.has(ref.id));
    if (!isAffected) continue;
    pinnedNotes.push({
      mark,
      ref,
      el: queryNoteEl(worldEl, mark.id),
      leaderEl: queryLeaderEl(worldEl, mark.id),
    });
  }
  return { targetIndex, cardEls, edgeBindings, followers, hiddenInkEls, pinnedNotes };
}

export function computeRigStep(
  gesture: Extract<Gesture, { kind: "rig" }>,
  world: Point,
  move: PendingMove,
  dragLineEnd: (
    line: LineInk,
    end: LineEnd,
    world: Point,
    shiftKey: boolean,
    targetIndex: SnapTargetIndex,
  ) => LineInk,
): { readonly next: Board; readonly readout: RigReadout | null } | null {
  const base = gesture.base;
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
  if (gesture.handle === "start" || gesture.handle === "end" || gesture.handle === "mid" || isWaypoint(gesture.handle)) {
    const line = base.ink.find((shape) => gesture.inkIds.has(shape.id));
    if (!line || !isLineInk(line)) return null;
    const moved = gesture.insertPoint
      ? editWaypoint(line, gesture.handle, world, true)
      : gesture.handle === "mid" || isWaypoint(gesture.handle)
        ? moveEndpoint(line, gesture.handle, world, move.shiftKey)
        : dragLineEnd(line, gesture.handle, world, move.shiftKey, gesture.dom.targetIndex);
    const next: Board = {
      ...base,
      ink: base.ink.map((shape) => (shape.id === line.id ? moved : shape)),
    };
    const readout: RigReadout | null =
      gesture.insertPoint || gesture.handle === "mid" || isWaypoint(gesture.handle)
        ? null
        : { kind: "angle", rad: Math.atan2(moved.y2 - moved.y1, moved.x2 - moved.x1) };
    return { next, readout };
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
    let box: Bounds | null = null;
    if (note.ref.kind === "card") {
      box = movedCardFrames.get(note.ref.id) ?? null;
    } else if (note.ref.kind === "shape") {
      const shape = shapeById.get(note.ref.id);
      if (shape) box = inkShapeBounds(shape);
    } else if (note.ref.kind === "edge") {
      const edgeBinding = dom.edgeBindings.find((binding) => binding.edge.id === note.ref.id);
      if (edgeBinding) {
        const fromFrame = edgeBinding.fromMoved
          ? (movedCardFrames.get(edgeBinding.edge.from) ?? edgeBinding.fromBase)
          : edgeBinding.fromBase;
        const toFrame = edgeBinding.toMoved
          ? (movedCardFrames.get(edgeBinding.edge.to) ?? edgeBinding.toBase)
          : edgeBinding.toBase;
        const mid = edgeGeometry(fromFrame, toFrame, edgeBinding.edge).mid;
        box = { x: mid.x, y: mid.y, w: 0, h: 0 };
      }
    }
    if (!box) continue;
    const anchor = noteAnchor(box, note.mark.note);
    if (note.el) {
      journal.style(note.el, "transform", `translate3d(${anchor.x}px, ${anchor.y}px, 0)`);
    }
    if (note.leaderEl) journal.attr(note.leaderEl, "d", leaderPath(box, note.mark.note));
  }
}
