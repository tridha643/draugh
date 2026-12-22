import { useCallback } from "react";
import type { Drawer, OverlayModal, Popover } from "./boardPanels";

export interface PanelToggles {
  readonly onToggleDrawer: (drawer: Drawer) => void;
  readonly closeActivity: () => void;
  readonly closeTimeline: () => void;
  readonly closeDialog: () => void;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly closeOverlay: () => void;
}

export function usePanelToggles(
  setDrawer: React.Dispatch<React.SetStateAction<Drawer | null>>,
  setPopover: React.Dispatch<React.SetStateAction<Popover | null>>,
  setOverlay: React.Dispatch<React.SetStateAction<OverlayModal | null>>,
): PanelToggles {
  const onToggleDrawer = useCallback(
    (target: Drawer) => setDrawer((current) => (current === target ? null : target)),
    [setDrawer],
  );
  const closeActivity = useCallback(
    () => setDrawer((current) => (current === "activity" ? null : current)),
    [setDrawer],
  );
  const closeTimeline = useCallback(
    () => setDrawer((current) => (current === "timeline" ? null : current)),
    [setDrawer],
  );
  const closeDialog = useCallback(
    () => setPopover((current) => (current === "search" || current === "overflow" ? current : null)),
    [setPopover],
  );
  const onMenuOpenChange = useCallback(
    (open: boolean) => {
      setPopover((current) => {
        if (open) return "overflow";
        return current === "overflow" ? null : current;
      });
    },
    [setPopover],
  );
  const closeOverlay = useCallback(() => setOverlay(null), [setOverlay]);

  return {
    onToggleDrawer,
    closeActivity,
    closeTimeline,
    closeDialog,
    onMenuOpenChange,
    closeOverlay,
  };
}
