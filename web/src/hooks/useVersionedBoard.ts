import { useCallback, useMemo, useRef, useState } from "react";
import { EMPTY_REMOTE_REBASE, type RemoteRebaseState } from "../engine/server-sync/remoteEpochs";
import { createVersionedHistory, type VersionedHistory } from "../engine/boardHistory";
import type { Board } from "../types";
import { EMPTY_BOARD } from "../engine/sampleBoard";

export function useVersionedBoard() {
  const [history, setHistoryState] = useState<VersionedHistory<Board, RemoteRebaseState>>(
    () => createVersionedHistory(EMPTY_BOARD, EMPTY_REMOTE_REBASE),
  );
  const historyRef = useRef(history);
  const [draft, setDraftState] = useState<Board | null>(null);
  const draftRef = useRef<Board | null>(null);

  const setHistory = useCallback((next: VersionedHistory<Board, RemoteRebaseState>) => {
    if (next === historyRef.current) return;
    historyRef.current = next;
    setHistoryState(next);
  }, []);
  const setDraft = useCallback((next: Board | null) => {
    if (next === draftRef.current) return;
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const liveBoard = useMemo(() => ({ historyRef, draftRef, setHistory, setDraft }), [setDraft, setHistory]);
  return { history, draft, liveBoard };
}

export type LiveBoard = ReturnType<typeof useVersionedBoard>["liveBoard"];
