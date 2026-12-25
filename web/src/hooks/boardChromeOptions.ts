import type { OrderedCard } from "../engine/cardOrder";
import type { ToastStore } from "../engine/toasts";
import type { Drawer, WorkspaceNav } from "./boardPanels";
import { type Tool } from "../types";
import type { CameraController } from "./useCameraController";
import type { CardInsertionsController } from "./useCardInsertions";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";

export interface UseBoardChromeOptions {
  readonly boardId: string;
  readonly state: BoardStateHandle;
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly appRef: React.RefObject<HTMLDivElement | null>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly camera: CameraController;
  readonly selection: SelectionController;
  readonly insertions: CardInsertionsController;
  readonly orderedCards: readonly OrderedCard[];
  readonly fitSelection: () => boolean;
  readonly focusCard: (cardId: string) => void;
  readonly focusFrame: (frameId: string) => void;
  readonly toasts: ToastStore;
  readonly showToast: (text: string) => void;
  readonly nav?: WorkspaceNav;
  readonly openImagePicker: () => void;
  readonly setToolFromPointer: (tool: Tool) => void;
  readonly setInstantUi: (instant: boolean) => void;
  readonly drawer: Drawer | null;
  readonly setDrawer: React.Dispatch<React.SetStateAction<Drawer | null>>;
  readonly toolLockedRef: React.RefObject<boolean>;
  readonly setLock: (locked: boolean) => void;
}
