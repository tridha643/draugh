import { useCallback, useEffect, useState } from "react";
import { DRAWER_MAX_PX, SIDEBAR_KEY, sidebarOpenDefault } from "./engine/workspace";
import { readStoredValue, writeStoredValue } from "./deskStorage";
import { blocksWorkspaceShortcut } from "./hooks/workspaceShortcuts";

const DRAWER_QUERY = `(max-width: ${DRAWER_MAX_PX}px)`;

export function useSidebarOpen() {
  const [open, setOpen] = useState(() => sidebarOpenDefault(readStoredValue(SIDEBAR_KEY), innerWidth));

  useEffect(() => {
    const query = matchMedia(DRAWER_QUERY);
    const onChange = (): void => setOpen(sidebarOpenDefault(readStoredValue(SIDEBAR_KEY), innerWidth));
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const toggleSidebar = useCallback(() => {
    setOpen((was) => {
      if (innerWidth > DRAWER_MAX_PX) writeStoredValue(SIDEBAR_KEY, was ? "0" : "1");
      return !was;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "b" || blocksWorkspaceShortcut(e.target)) return;
      e.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  return { open, setOpen, toggleSidebar };
}
