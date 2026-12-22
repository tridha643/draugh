import type { RiggingBoxHandle } from "../components/RiggingBox";
import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import { applyArrowPrefs, type ArrowPrefs } from "../engine/arrowPrefs";
import type { Camera } from "../engine/camera";
import type { PanVelocity } from "../engine/cameraMotion";
import type { DomJournal } from "../engine/gesture";
import type { Guide, SnapIndex } from "../engine/alignmentGuides";
import { markRef } from "../engine/notes";
import type { NoteResizeEdge, NoteSize } from "../engine/notePlacement";
import type { TargetLookup } from "../engine/noteTargetBounds";
import { TLDRAW_COLORS } from "../engine/tldrawColors";
import type { RigHandle } from "../engine/rigHandles";
import type { CardAnchorLayout } from "../engine/anchoredInk";
import { bindingFor, isLineInk, type LineInk } from "../engine/lineBindings";
import { boundFollowers } from "../engine/followBindings";
import { createSnapTargetIndex, type SnapHit, type SnapTargetIndex } from "../engine/snap";
import { snapTargets } from "../engine/snapTargets";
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
  readonly boundsAt: (dx: number, dy: number) => Bounds;
}

export interface EdgeElements {
  readonly shaftEl: SVGPathElement | null;
  readonly arrowEl: SVGPathElement | null;
  readonly midEl: SVGCircleElement | null;
}

export interface DragEdgeBinding extends EdgeElements {
  readonly edge: Edge;
  readonly fromMoved: boolean;
  readonly toMoved: boolean;
  readonly fromBase: Frame;
  readonly toBase: Frame;
}

export interface PinnedShapeNote {
  readonly shapeId: string;
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
}

export interface FollowPlan {
  readonly targetIndex: SnapTargetIndex;
  readonly carried: ReadonlySet<string>;
  readonly followers: readonly LineInk[];
  readonly loneLine: LineInk | null;
  readonly hiddenEls: readonly SVGElement[];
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
  readonly ink: SVGElement[];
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
      recognize: boolean;
      snapped?: Extract<InkShape, { x1: number }>;
      highlighter?: boolean;
      fromCard: string | null;
      targetIndex: SnapTargetIndex | null;
      startHit: SnapHit | null;
      endHit: SnapHit | null;
    }
  | {
      kind: "erase";
      base: Board;
      result: Board;
      last: Point;
      trail: Point[];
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
      notes: DragNoteBinding[];
      follow: FollowPlan | null;
    }
  | { kind: "lasso"; points: Point[] }
  | { kind: "laser" }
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
      start: Point;
      frame: Frame | null;
      size: NoteSize;
      el: HTMLElement | null;
      leaderEl: SVGPathElement | null;
      snapIndex: SnapIndex;
      moved: boolean;
      at: Point;
      shift: boolean;
    }
  | {
      kind: "note-resize";
      id: string;
      edge: NoteResizeEdge;
      origin: Point;
      start: NoteSize;
      el: HTMLElement | null;
      size: NoteSize;
    };

export interface PendingMove {
  readonly world: Point;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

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

export function edgeElementsOf(groupEl: SVGGElement | null): EdgeElements {
  return {
    shaftEl: groupEl?.querySelector<SVGPathElement>("path[data-edge-shaft]") ?? null,
    arrowEl: groupEl?.querySelector<SVGPathElement>("path[data-edge-arrow]") ?? null,
    midEl: groupEl?.querySelector<SVGCircleElement>("circle[data-edge-mid]") ?? null,
  };
}

function bindMovedEdge(
  world: HTMLElement,
  edge: Edge,
  movingCardIds: ReadonlySet<string>,
  frameMap: ReadonlyMap<string, Frame>,
): DragEdgeBinding | null {
  const fromMoved = movingCardIds.has(edge.from);
  const toMoved = movingCardIds.has(edge.to);
  if (!fromMoved && !toMoved) return null;
  const fromBase = frameMap.get(edge.from);
  const toBase = frameMap.get(edge.to);
  if (!fromBase || !toBase) return null;
  const groupEl = world.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(edge.id)}"]`);
  if (!groupEl) return null;
  return { edge, fromMoved, toMoved, fromBase, toBase, ...edgeElementsOf(groupEl) };
}

export function collectEdgeBindings(
  world: HTMLElement | null,
  edges: readonly Edge[],
  movingCardIds: ReadonlySet<string>,
  frameMap: ReadonlyMap<string, Frame>,
): DragEdgeBinding[] {
  if (!world || movingCardIds.size === 0) return [];
  return edges.flatMap((edge) => bindMovedEdge(world, edge, movingCardIds, frameMap) ?? []);
}

export function inkElementsOf(world: HTMLElement | null, ids: Iterable<string>): SVGElement[] {
  const elements: SVGElement[] = [];
  for (const id of ids) {
    const element = world?.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
    if (element) elements.push(element);
  }
  return elements;
}

function pinnedShapeNotes(
  world: HTMLElement | null,
  marks: readonly Mark[],
  shapeIds: ReadonlySet<string>,
): PinnedShapeNote[] {
  const pinned: PinnedShapeNote[] = [];
  for (const mark of marks) {
    if (!mark.note || mark.status === "resolved") continue;
    const ref = markRef(mark);
    if (!ref || ref.kind !== "shape" || !shapeIds.has(ref.id)) continue;
    pinned.push({
      shapeId: ref.id,
      mark,
      el: world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(mark.id)}"]`) ?? null,
      leaderEl: world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(mark.id)}"]`) ?? null,
    });
  }
  return pinned;
}

export function planFollow(
  world: HTMLElement | null,
  base: Board,
  carried: ReadonlySet<string>,
  skip: ReadonlySet<string>,
  loneLineId: string | null,
): FollowPlan | null {
  const followerIds = new Set(boundFollowers(base.ink, carried, skip));
  const loneLine =
    base.ink.find((shape): shape is LineInk => shape.id === loneLineId && isLineInk(shape)) ?? null;
  if (loneLine === null && followerIds.size === 0) return null;

  const followers = base.ink.filter(
    (shape): shape is LineInk => followerIds.has(shape.id) && isLineInk(shape),
  );
  const hiddenIds = new Set(followerIds);
  if (loneLine) hiddenIds.add(loneLine.id);

  return {
    targetIndex: createSnapTargetIndex(snapTargets(base)),
    carried,
    followers,
    loneLine,
    hiddenEls: inkElementsOf(world, hiddenIds),
    pinnedNotes: pinnedShapeNotes(world, base.marks, hiddenIds),
  };
}
