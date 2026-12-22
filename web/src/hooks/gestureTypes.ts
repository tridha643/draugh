import type { RiggingBoxHandle } from "../components/RiggingBox";
import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import { applyArrowPrefs, type ArrowPrefs } from "../engine/arrowPrefs";
import type { Camera, PanVelocity } from "../engine/camera";
import type { DomJournal } from "../engine/gesture";
import type { Guide, SnapIndex } from "../engine/interaction";
import { markRef, type NoteResizeEdge, type NoteSize, type TargetLookup } from "../engine/notes";
import { TLDRAW_COLORS } from "../engine/tldrawColors";
import type { RigHandle } from "../engine/riggingGeometry";
import type { CardAnchorLayout } from "../engine/sectionAnchor";
import {
  bindingFor,
  boundFollowers,
  createSnapTargetIndex,
  isLineInk,
  snapTargets,
  type LineInk,
  type SnapHit,
  type SnapTargetIndex,
} from "../engine/snap";
import type { PointerSample } from "../engine/spring";
import type { ActiveInkOverlayHandle } from "../primitives/InkLayer";
import type {
  Board,
  Card,
  Edge,
  Frame,
  InkPoint,
  InkShape,
  Mark,
  RoughKind,
  Tool,
} from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { useBoardState } from "../useBoardState";
import type { SelectionSnapshot, TextDraft } from "./canvasHelpers";
import type { SectionAnchorsController } from "./useSectionAnchors";
import type { SelectionController } from "./useSelectionState";

export interface GestureContext {
  readonly state: ReturnType<typeof useBoardState>;
  readonly board: Board;
  readonly tool: Tool;
  readonly camera: Camera;
  readonly worldEl: HTMLDivElement | null;
  readonly journal: DomJournal;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly anchorLayouts: ReadonlyMap<string, CardAnchorLayout>;
  readonly selection: SelectionController;
  readonly sectionAnchors: SectionAnchorsController;
  readonly activeInk: ActiveInkOverlayHandle | null;
  readonly selectionOverlay: SelectionOverlayHandle | null;
  readonly rig: RiggingBoxHandle | null;
  readonly arrowPrefs: ArrowPrefs;
  readonly isDoubleTap: (key: string) => boolean;
  readonly beginGesture: (gesture: Gesture | null) => void;
  readonly showSnap: (hits: readonly SnapHit[]) => void;
  readonly markDragging: () => void;
  readonly setTextDraft: React.Dispatch<React.SetStateAction<TextDraft | null>>;
  readonly afterCreate: () => boolean;
  readonly connectCards: (from: string, to: string) => void;
  readonly resolveAndPatchAnchor: (shape: InkShape, card: Card) => void;
}

export interface DragCardBinding {
  readonly id: string;
  readonly el: HTMLElement;
  readonly base: Frame;
}

export interface DragNoteBinding {
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
  /** Bounds of the note's object at a drag offset. */
  readonly boundsAt: (dx: number, dy: number) => Bounds;
}

export interface DragEdgeBinding {
  readonly edge: Edge;
  readonly fromMoved: boolean;
  readonly toMoved: boolean;
  readonly fromBase: Frame;
  readonly toBase: Frame;
  readonly shaftEl: SVGPathElement | null;
  readonly arrowEl: SVGPathElement | null;
  readonly midEl: SVGCircleElement | null;
}

export interface PinnedShapeNote {
  readonly shapeId: string;
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
}

/** Bound arrows that ride along with a drag, previewed imperatively in ActiveInkOverlay (zero React renders). */
export interface FollowPlan {
  readonly targetIndex: SnapTargetIndex;
  /** Target keys (`card:id`, `shape:id`, `frame:id`) that move with the drag. */
  readonly carried: ReadonlySet<string>;
  /** Bound line shapes following this drag. */
  readonly followers: readonly LineInk[];
  /** A lone selected line being moved: previewed imperatively so its ends can magnet-snap. */
  readonly loneLine: LineInk | null;
  /** Original `<g data-ink-id>` elements hidden via journal while the imperative preview renders them. */
  readonly hiddenEls: readonly SVGElement[];
  /** Open notes pinned to a follower or lone line so they travel smoothly too. */
  readonly pinnedNotes: readonly PinnedShapeNote[];
}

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

export interface MoveSession {
  readonly base: Board;
  readonly movingBounds: Bounds;
  readonly snapIndex: SnapIndex;
  readonly cards: DragCardBinding[];
  readonly notes: DragNoteBinding[];
  readonly edges: DragEdgeBinding[];
  /** Selected ink groups, moved by CSS transform until the single pointerup commit. */
  readonly ink: SVGElement[];
  /** Carry the rigging box with the selection (its imperative `setDragOffset`). */
  readonly carryRig: boolean;
  readonly follow: FollowPlan | null;
}

export type Gesture =
  | {
      kind: "pan";
      last: Point;
      xs: readonly PointerSample[];
      ys: readonly PointerSample[];
      velocity: PanVelocity;
      at: number;
    }
  /** Two-finger touch: pinch-zoom around the midpoint and pan with it, from the camera and finger spots at touchdown. */
  | { kind: "pinch"; start: Camera; ids: readonly [number, number]; from: readonly [Point, Point] }
  | {
      kind: "move";
      ids: ReadonlySet<string>;
      inkIds: ReadonlySet<string>;
      origin: Point;
      moved: boolean;
      session: MoveSession | null;
      lastDx: number;
      lastDy: number;
      lastGuides: readonly Guide[];
    }
  | {
      kind: "rig";
      handle: RigHandle;
      insertPoint?: boolean;
      origin: Point;
      base: Board;
      cardIds: ReadonlySet<string>;
      inkIds: ReadonlySet<string>;
      result: Board | null;
      /** Pre-indexed snap targets and DOM bindings built once at drag start for 0-setDraft rig frames. */
      dom: RigDomBindings;
    }
  | {
      kind: "marquee";
      origin: Point;
      last: Point;
      moved: boolean;
      base: ReadonlySet<string>;
      baseInk: ReadonlySet<string>;
      baseNotes: ReadonlySet<string>;
      geometry?: {
        board: Board;
        targets: TargetLookup;
        shapes: { id: string; bounds: Bounds; clip: Bounds | undefined }[];
        notes: { key: string; box: Bounds }[];
      };
      /** Selection before the press, put back when Escape cancels the marquee. */
      prev: SelectionSnapshot;
    }
  | {
      kind: "draw";
      id: string;
      seed: number;
      drawKind: "stroke" | RoughKind;
      size: number;
      points: InkPoint[];
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      fill: boolean;
      /** Draw-to-shape: snap the finished stroke to a rough primitive. */
      recognize: boolean;
      snapped?: Extract<InkShape, { x1: number }>;
      highlighter?: boolean;
      /** Arrow tool: card the drag started on; releasing on another card connects them. */
      fromCard: string | null;
      /** Line / arrow: pre-indexed magnetic targets and the ports each end is snapped to. */
      targetIndex: SnapTargetIndex | null;
      startHit: SnapHit | null;
      endHit: SnapHit | null;
    }
  | {
      kind: "erase";
      base: Board;
      result: Board;
      /** Last pointer sample already erased along; the next segment starts here. */
      last: Point;
      /** Pointer samples since the last frame, erased segment by segment so a fast swipe skips nothing. */
      trail: Point[];
      /** Ink as drawn at press time: anchored shapes at their scrolled spot, hidden ones left out. */
      visual: readonly InkShape[];
    }
  | { kind: "frame-draw"; origin: Point }
  | {
      kind: "frame-move";
      id: string;
      origin: Point;
      base: Board;
      frameBase: Bounds;
      moved: boolean;
      dx: number;
      dy: number;
      session: MoveSession | null;
      frameEls: { el: HTMLElement; base: Bounds; clip: SVGRectElement | null }[];
      inkEls: SVGElement[];
      /** Notes pinned to the frame or to ink inside it; card notes ride `session`. */
      notes: DragNoteBinding[];
      follow: FollowPlan | null;
    }
  | { kind: "lasso"; points: Point[] }
  | { kind: "laser" }
  /** Dragging a selected edge's midpoint handle: bends the card-bound curve (or slides the elbow) via DOM journal. */
  | {
      kind: "edge-bend";
      id: string;
      edge: Edge;
      from: Frame;
      to: Frame;
      shaftEl: SVGPathElement | null;
      arrowEl: SVGPathElement | null;
      midEl: SVGCircleElement | null;
      patch: Partial<Edge> | null;
    }
  | {
      kind: "note-move";
      id: string;
      origin: Point;
      /** Note top-left at press time, in world units. */
      start: Point;
      frame: Frame | null;
      size: NoteSize;
      el: HTMLElement | null;
      leaderEl: SVGPathElement | null;
      snapIndex: SnapIndex;
      moved: boolean;
      at: Point;
      /** Shift-press: a click toggles this note in the selection instead of selecting it alone. */
      shift: boolean;
    }
  | {
      kind: "note-resize";
      id: string;
      edge: NoteResizeEdge;
      origin: Point;
      /** Note box at press time, in world units. */
      start: NoteSize;
      el: HTMLElement | null;
      size: NoteSize;
    };

/** Latest pointer sample of a drag, painted on the next animation frame. */
export interface PendingMove {
  readonly world: Point;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** Gestures that hide the selection toolbar from pointerdown; drags hide it once they actually move. */
export const INSTANT_GESTURES: ReadonlySet<Gesture["kind"]> = new Set([
  "pan",
  "pinch",
  "marquee",
  "lasso",
  "draw",
  "erase",
  "frame-draw",
  "rig",
  "laser",
]);

/** Single-pointer gestures a second touch turns into a pinch: none has written to the board yet, so dropping them is clean. */
export const PINCH_PREEMPTS: ReadonlySet<Gesture["kind"]> = new Set([
  "pan",
  "marquee",
  "lasso",
  "laser",
  "draw",
]);

export function materializeDraw(
  gesture: Extract<Gesture, { kind: "draw" }>,
  prefs: ArrowPrefs,
): InkShape {
  if (gesture.snapped) return gesture.snapped;
  if (gesture.drawKind === "stroke") {
    return {
      id: gesture.id,
      seed: gesture.seed,
      kind: "stroke",
      size: gesture.size,
      points: gesture.points,
      ...(gesture.highlighter ? { highlighter: true, color: TLDRAW_COLORS.yellow } : {}),
    };
  }
  const bindings = {
    ...(gesture.startHit ? { startBinding: bindingFor(gesture.startHit) } : {}),
    ...(gesture.endHit ? { endBinding: bindingFor(gesture.endHit) } : {}),
  };
  return applyArrowPrefs(
    {
      id: gesture.id,
      seed: gesture.seed,
      kind: gesture.drawKind,
      x1: gesture.x1,
      y1: gesture.y1,
      x2: gesture.x2,
      y2: gesture.y2,
      ...(gesture.fill ? { fillStyle: "hachure" as const } : {}),
      ...bindings,
    },
    prefs,
  );
}

/** Queries DOM elements for every edge connected to at least one moving card. */
export function collectEdgeBindings(
  world: HTMLElement | null,
  edges: readonly Edge[],
  movingCardIds: ReadonlySet<string>,
  frameMap: ReadonlyMap<string, Frame>,
): DragEdgeBinding[] {
  if (!world || movingCardIds.size === 0) return [];
  const bindings: DragEdgeBinding[] = [];
  for (const edge of edges) {
    const fromMoved = movingCardIds.has(edge.from);
    const toMoved = movingCardIds.has(edge.to);
    if (!fromMoved && !toMoved) continue;
    const fromBase = frameMap.get(edge.from);
    const toBase = frameMap.get(edge.to);
    if (!fromBase || !toBase) continue;
    const groupEl = world.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(edge.id)}"]`);
    if (!groupEl) continue;
    bindings.push({
      edge,
      fromMoved,
      toMoved,
      fromBase,
      toBase,
      shaftEl: groupEl.querySelector<SVGPathElement>("path[data-edge-shaft]"),
      arrowEl: groupEl.querySelector<SVGPathElement>("path[data-edge-arrow]"),
      midEl: groupEl.querySelector<SVGCircleElement>("circle[data-edge-mid]"),
    });
  }
  return bindings;
}

/** A follow plan when the drag carries a bound arrow's target (or moves a lone line), else null: zero setDraft renders. */
export function planFollow(
  world: HTMLElement | null,
  base: Board,
  carried: ReadonlySet<string>,
  skip: ReadonlySet<string>,
  loneLineId: string | null,
): FollowPlan | null {
  const followerIds = new Set(boundFollowers(base.ink, carried, skip));
  const loneLine =
    loneLineId === null
      ? null
      : ((base.ink.find((shape) => shape.id === loneLineId && isLineInk(shape)) as
          | LineInk
          | undefined) ?? null);
  if (loneLine === null && followerIds.size === 0) return null;

  const followers = base.ink.filter(
    (shape): shape is LineInk => followerIds.has(shape.id) && isLineInk(shape),
  );
  const hiddenIds = new Set(followerIds);
  if (loneLine) hiddenIds.add(loneLine.id);

  const hiddenEls: SVGElement[] = [];
  if (world) {
    for (const id of hiddenIds) {
      const element = world.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
      if (element) hiddenEls.push(element);
    }
  }

  const pinnedNotes: PinnedShapeNote[] = [];
  for (const mark of base.marks) {
    if (!mark.note || mark.status === "resolved") continue;
    const ref = markRef(mark);
    if (!ref || ref.kind !== "shape" || !hiddenIds.has(ref.id)) continue;
    pinnedNotes.push({
      shapeId: ref.id,
      mark,
      el: world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(mark.id)}"]`) ?? null,
      leaderEl: world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(mark.id)}"]`) ?? null,
    });
  }

  return {
    targetIndex: createSnapTargetIndex(snapTargets(base)),
    carried,
    followers,
    loneLine,
    hiddenEls,
    pinnedNotes,
  };
}
