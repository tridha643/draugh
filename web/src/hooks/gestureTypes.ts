import type { PointerEvent as ReactPointerEvent } from "react";
import type { RiggingBoxHandle, SelectionOverlayHandle } from "./canvasHandles";
import type { Guide, SnapIndex } from "../engine/alignmentGuides";
import type { CardAnchorLayout } from "../engine/anchoredInk";
import type { ArrowPrefs } from "../engine/arrowPrefs";
import type { Camera } from "../engine/camera";
import type { PanVelocity } from "../engine/cameraMotion";
import type { DomJournal } from "../engine/gesture";
import type { NoteResizeEdge, NoteSize } from "../engine/notePlacement";
import type { TargetLookup } from "../engine/noteTargetBounds";
import type { RigHandle } from "../engine/rigHandles";
import type { SnapHit, SnapTargetIndex } from "../engine/snap";
import type { PointerSample } from "../engine/spring";
import type { ActiveInkOverlayHandle } from "../primitives/ActiveInkOverlay";
import type { Board, Card, Edge, Frame, InkPoint, InkShape, RoughKind, Tool } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { useBoardState } from "./useBoardState";
import type { FollowPlan } from "./dragFollowers";
import type { DragNoteBinding } from "./dragNotes";
import type { MoveSession } from "./moveSession";
import type { RigDomBindings } from "./rigDomBindings";
import type { SelectionSnapshot } from "./selectionSnapshot";
import type { TextDraft } from "./textDraft";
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

export interface TouchPress {
  readonly event: ReactPointerEvent<HTMLDivElement>;
  readonly world: Point;
}

export interface CardSwipe {
  readonly move: (at: Point, time: number) => void;
  readonly end: (liftedAt: number | null) => void;
}

export type StartCardSwipe = (context: GestureContext, event: ReactPointerEvent, at: Point) => CardSwipe | null;

export type Gesture =
  | {
      kind: "pan";
      last: Point;
      xs: readonly PointerSample[];
      ys: readonly PointerSample[];
      velocity: PanVelocity;
      at: number;
      tapUntilMoved?: TouchPress;
      swipe?: CardSwipe | null;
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
      key: string;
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
      key: string;
      edge: NoteResizeEdge;
      origin: Point;
      start: NoteSize;
      el: HTMLElement | null;
      size: NoteSize;
    };

export type GestureOf = { readonly [K in Gesture["kind"]]: Extract<Gesture, { kind: K }> };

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
