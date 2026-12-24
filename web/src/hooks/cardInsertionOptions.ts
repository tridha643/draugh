import type { ArrowPrefs } from "../engine/arrowPrefs";
import { type DeskClient } from "../engine/server-sync/deskClient";
import type { CameraController } from "./useCameraController";
import type { SelectionController } from "./useSelectionState";
import type { BoardStateHandle } from "./boardStateHandle";

export interface CardInsertionOptions {
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly worldRef: React.RefObject<HTMLElement | null>;
  readonly readonlyRef: React.RefObject<boolean>;
  readonly client: DeskClient;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly arrowPrefsRef: React.RefObject<ArrowPrefs>;
  readonly showToast: (text: string) => void;
}
