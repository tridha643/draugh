import { useCallback, useRef, useState } from "react";
import type { ToastStore } from "./engine/toasts";
import { AUTO_SELECT } from "./hooks/canvasHelpers";
import type { Tool } from "./types";

export function useToolMode(toasts: ToastStore) {
  const [tool, setToolState] = useState<Tool>("select");
  const [toolLocked, setToolLocked] = useState(false);
  const [instantUi, setInstantUi] = useState(false);

  const toolRef = useRef(tool);
  toolRef.current = tool;
  const toolLockedRef = useRef(toolLocked);
  toolLockedRef.current = toolLocked;

  const setToolFromPointer = useCallback((next: Tool) => {
    setInstantUi(false);
    setToolState(next);
  }, []);

  const setToolFromKeyboard = useCallback((next: Tool) => {
    setInstantUi(true);
    setToolState(next);
  }, []);

  const afterCreate = useCallback((): boolean => {
    if (toolLockedRef.current || !AUTO_SELECT.has(toolRef.current)) return false;
    setToolFromPointer("select");
    return true;
  }, [setToolFromPointer]);

  const setLock = useCallback(
    (on: boolean) => {
      setToolLocked(on);
      toasts.show({ text: on ? "Tool lock on" : "Tool lock off", key: "tool-lock" });
    },
    [toasts],
  );

  return { tool, setToolState, toolLocked, toolLockedRef, instantUi, setInstantUi, setToolFromPointer, setToolFromKeyboard, afterCreate, setLock };
}
