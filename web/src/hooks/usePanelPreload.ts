import { useEffect } from "react";
import { loadCommandPalette, loadSearchBar, loadSelectionToolbar } from "../components/panelLoaders";
import { loadRiggingBox } from "../components/CanvasStage";

export function usePanelPreload(loaded: boolean): void {
  useEffect(() => {
    if (!loaded) return;
    const warm = (): void => {
      void loadCommandPalette();
      void loadSelectionToolbar();
      void loadSearchBar();
      void loadRiggingBox();
    };
    const requestIdle =
      typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    if (requestIdle) {
      const handle = requestIdle(warm, { timeout: 1500 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(warm, 600);
    return () => clearTimeout(timer);
  }, [loaded]);
}
