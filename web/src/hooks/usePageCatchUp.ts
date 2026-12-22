import { useEffect, useRef, type RefObject } from "react";
import { DeskClient } from "../engine/server-sync/deskClient";
import type { BoardActivity } from "../engine/workspace";

const FOCUS_REFRESH_MS = 1000;

interface PageCatchUpOptions {
  client: DeskClient;
  flushPending: (keepalive: boolean) => void;
  flushCardDeletes: () => void;
  rereadBoard: () => void;
  workspaceRef: RefObject<((activity: BoardActivity | null) => void) | undefined>;
}

export function usePageCatchUp({ client, flushPending, flushCardDeletes, rereadBoard, workspaceRef }: PageCatchUpOptions) {
  const lastFocusRefreshRef = useRef(0);
  const flushRef = useRef(flushPending);
  flushRef.current = flushPending;

  const flushDeletesRef = useRef(flushCardDeletes);
  flushDeletesRef.current = flushCardDeletes;

  useEffect(() => {
    const catchUp = (): void => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < FOCUS_REFRESH_MS) return;
      lastFocusRefreshRef.current = now;
      rereadBoard();
      workspaceRef.current?.(null);
    };
    const onHide = (): void => {
      flushRef.current(true);
      flushDeletesRef.current();
    };
    const onPageHide = (): void => {
      client.flushFrames();
      onHide();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flushRef.current(true);
      else if (document.visibilityState === "visible") catchUp();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("focus", catchUp);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("focus", catchUp);
      document.removeEventListener("visibilitychange", onVisibility);
      onHide();
    };
  }, [client, rereadBoard, workspaceRef]);
}
