import type { LaserOverlayHandle } from "../components/LaserOverlay";
import type { RiggingBoxHandle } from "../components/RiggingBox";
import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import type { ArrowPrefs } from "../engine/arrowPrefs";
import type { TargetLookup } from "../engine/noteTargetBounds";
import type { SnapTargetIndex } from "../engine/snap";
import type { ActiveInkOverlayHandle } from "../primitives/ActiveInkOverlay";
import type { Board, Card, Frame, InkShape, Tool } from "../types";
import type { Point } from "../../../src/domain/geo";
import type { Gesture } from "./gestureTypes";
import type { TextDraft } from "./textDraft";
import type { CameraController } from "./useCameraController";
import type { SectionAnchorsController } from "./useSectionAnchors";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";

export interface CanvasRefs {
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly activeInkRef: React.RefObject<ActiveInkOverlayHandle | null>;
  readonly selectionOverlayRef: React.RefObject<SelectionOverlayHandle | null>;
  readonly laserRef: React.RefObject<LaserOverlayHandle | null>;
  readonly rigRef: React.RefObject<RiggingBoxHandle | null>;
}

export interface UseCanvasGesturesOptions {
  readonly state: BoardStateHandle;
  readonly board: Board;
  readonly tool: Tool;
  readonly spaceHeld: boolean;
  readonly diveId: string | null;
  readonly searchOpen: boolean;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly hoverTargetIndex: SnapTargetIndex | null;
  readonly refs: CanvasRefs;
  readonly gestureRef: React.MutableRefObject<Gesture | null>;
  readonly arrowPrefsRef: React.RefObject<ArrowPrefs>;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly sectionAnchors: SectionAnchorsController;
  readonly onGestureInteractingChange: (active: boolean) => void;
  readonly setHoverCardId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setTextDraft: React.Dispatch<React.SetStateAction<TextDraft | null>>;
  readonly textDraft: TextDraft | null;
  readonly afterCreate: () => boolean;
  readonly startNote: (world: Point) => void;
  readonly connectCards: (from: string, to: string) => void;
  readonly openCard: (id: string) => void;
}
