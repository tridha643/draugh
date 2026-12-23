import type { OrderedCard } from "../engine/cardOrder";
import type { TargetLookup } from "../engine/noteTargetBounds";
import type { Drawer, WorkspaceNav } from "../hooks/boardPanels";
import type { TextDraft } from "../hooks/textDraft";
import type { BoardChromeController } from "../hooks/useBoardChrome";
import type { CameraController } from "../hooks/useCameraController";
import type { CanvasGesturesController } from "../hooks/useCanvasGestures";
import type { CardInsertionsController } from "../hooks/useCardInsertions";
import type { NoteActionsController } from "../hooks/useNoteActions";
import type { SectionAnchorsController } from "../hooks/useSectionAnchors";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card, Frame, InkShape, Tool } from "../types";
import type { useBoardState } from "../hooks/useBoardState";
import type { MinimapHandle } from "../hooks/canvasHandles";
import type { StartCardSwipe } from "../hooks/gestureTypes";

export interface HudRefs {
  readonly imageInputRef: React.RefObject<HTMLInputElement | null>;
  readonly zoomTextRef: React.RefObject<HTMLButtonElement | null>;
  readonly minimapRef: React.RefObject<MinimapHandle | null>;
  readonly cardSwipeRef: React.RefObject<StartCardSwipe | null>;
}

export interface BoardHudProps {
  readonly boardId: string;
  readonly nav?: WorkspaceNav;
  readonly state: ReturnType<typeof useBoardState>;
  readonly camera: CameraController;
  readonly selection: SelectionController;
  readonly anchors: SectionAnchorsController;
  readonly notes: NoteActionsController;
  readonly insertions: CardInsertionsController;
  readonly gestures: CanvasGesturesController;
  readonly chrome: BoardChromeController;
  readonly refs: HudRefs;
  readonly tool: Tool;
  readonly toolLocked: boolean;
  readonly instantUi: boolean;
  readonly interacting: boolean;
  readonly dockHint: string | null;
  readonly drawer: Drawer | null;
  readonly diveId: string | null;
  readonly textDraft: TextDraft | null;
  readonly rigging: boolean;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly orderedCards: readonly OrderedCard[];
  readonly onTool: (tool: Tool) => void;
  readonly onFocusCard: (cardId: string) => void;
  readonly onExpandCard: (cardId: string) => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onNavigateDive: (cardId: string) => void;
  readonly onCloseDive: () => void;
  readonly onNotify: (text: string) => void;
  readonly onReverted: () => void;
}
