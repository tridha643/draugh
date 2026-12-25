import type { Tool } from "../types";
import type { Drawer } from "./boardPanels";
import type { Gesture } from "./gestureTypes";
import type { BoardChromeController } from "./useBoardChrome";
import type { CameraController } from "./useCameraController";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";

export interface UseKeyboardShortcutsOptions {
  readonly diveId: string | null;
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly readonlyRef: React.RefObject<boolean>;
  readonly toolLockedRef: React.RefObject<boolean>;
  readonly gestureRef: React.RefObject<Gesture | null>;
  readonly abortGestureRef: React.RefObject<() => boolean>;
  readonly fitSelection: () => boolean;
  readonly focusCardRef: React.RefObject<(cardId: string) => void>;
  readonly focusFrameRef: React.RefObject<(frameId: string) => void>;
  readonly chrome: BoardChromeController;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly setSpaceHeld: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setInstantUi: (instant: boolean) => void;
  readonly setToolFromKeyboard: (tool: Tool) => void;
  readonly setLock: (locked: boolean) => void;
  readonly setDiveId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setHoverCardId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setDrawer: React.Dispatch<React.SetStateAction<Drawer | null>>;
  readonly openImagePicker: () => void;
  readonly sendReview: () => Promise<void>;
  readonly preloadCommandPalette: () => void;
}
