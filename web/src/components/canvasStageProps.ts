import type { TargetLookup } from "../engine/noteTargetBounds";
import type { TextDraft } from "../hooks/textDraft";
import type { CameraController } from "../hooks/useCameraController";
import type { CanvasRefs } from "../hooks/canvasGestureOptions";
import type { CanvasGesturesController } from "../hooks/useCanvasGestures";
import type { CardInsertionsController } from "../hooks/useCardInsertions";
import type { InspectorController } from "../hooks/useInspector";
import type { NoteActionsController } from "../hooks/useNoteActions";
import type { SectionAnchorsController } from "../hooks/useSectionAnchors";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card, Frame, InkShape, Tool } from "../types";
import type { useBoardState } from "../hooks/useBoardState";

export interface CanvasStageProps {
  readonly state: ReturnType<typeof useBoardState>;
  readonly refs: CanvasRefs;
  readonly camera: CameraController;
  readonly selection: SelectionController;
  readonly anchors: SectionAnchorsController;
  readonly notes: NoteActionsController;
  readonly inspector: InspectorController;
  readonly insertions: CardInsertionsController;
  readonly gestures: CanvasGesturesController;
  readonly tool: Tool;
  readonly spaceHeld: boolean;
  readonly diveId: string | null;
  readonly hoverCardId: string | null;
  readonly interacting: boolean;
  readonly searchMatches: ReadonlySet<string> | null;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly textDraft: TextDraft | null;
  readonly rigging: boolean;
  readonly onExpandCard: (cardId: string) => void;
  readonly onNotify: (text: string) => void;
  readonly onContentHeight: (cardId: string, height: number) => void;
}
