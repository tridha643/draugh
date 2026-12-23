import { useEffect } from "react";
import { whenIdle } from "../engine/whenIdle";
import { loadCommandPalette, loadSearchBar, loadSelectionToolbar } from "./panelLoaders";
import { loadRiggingBox } from "./CanvasStage";

export function usePanelPreload(loaded: boolean): void {
  useEffect(() => {
    if (!loaded) return;
    const warm = (): void => {
      void loadCommandPalette();
      void loadSelectionToolbar();
      void loadSearchBar();
      void loadRiggingBox();
    };
    return whenIdle(warm, 1500, 600);
  }, [loaded]);
}
