import { useCallback, useEffect, useRef } from "react";
import { parseBridgeMessage, sendCardAsset } from "./engine/bridge";
import { findTrustedSourceFrame } from "./engine/frameTrust";
import { sandboxOrigin } from "./engine/server-sync/cardUrls";
import { adjacentBoardId, boardSwitchStep, type ProjectGroup } from "./engine/workspace";
import { blocksWorkspaceShortcut, boardJumpTarget } from "./hooks/workspaceShortcuts";
import { hasOpenDialog, portalTarget } from "./host";

export function useDeskNavigation(groups: readonly ProjectGroup[], boardId: string, onSelectBoard: (id: string) => void): void {
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;

  const switchBoard = useCallback(
    (step: -1 | 1) => {
      const next = adjacentBoardId(groupsRef.current, boardIdRef.current, step);
      if (next !== null) onSelectBoard(next);
    },
    [onSelectBoard],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = boardJumpTarget(e, groupsRef.current);
      const step = boardSwitchStep(e);
      if ((target === null && step === 0) || blocksWorkspaceShortcut(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (target !== null) onSelectBoard(target);
      else if (step !== 0) switchBoard(step);
    };
    const onMessage = (e: MessageEvent): void => {
      const msg = parseBridgeMessage(e.data);
      if (msg?.kind !== "switch-board" && msg?.kind !== "asset") return;
      const frame = findTrustedSourceFrame(e, portalTarget().querySelectorAll("iframe"), sandboxOrigin());
      if (frame === null) return;
      if (msg.kind === "asset") void sendCardAsset(frame.contentWindow, msg.path);
      else if (!hasOpenDialog()) switchBoard(msg.step);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("message", onMessage);
    };
  }, [onSelectBoard, switchBoard]);
}
