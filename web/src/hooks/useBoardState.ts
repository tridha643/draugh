import { useCallback, useRef } from "react";
import type { FocusTarget } from "../engine/server-sync/deskEvents";
import { canRedo, canUndo } from "../engine/boardHistory";
import type { BoardActivity } from "../engine/workspace";
import { useAgentWriteGlow } from "./useAgentWriteGlow";
import { useBoardPalette } from "./useBoardPalette";
import { useCanvasSaves } from "./useCanvasSaves";
import { defaultLiveTransport, type LiveTransport } from "../host";
import type { Board } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { useDeskClient } from "./useDeskClient";
import type { BoardSession } from "./boardSession";
import { useVersionedBoard } from "./useVersionedBoard";
import { useNoteSaves } from "./useNoteSaves";
import { useRemoteChanges } from "./useRemoteChanges";
import { useBoardEdits } from "./useBoardEdits";
import { useAutoFitHeights } from "./useAutoFitHeights";
import { useCardDeletes } from "./useCardDeletes";
import { useBoardRefresh } from "./useBoardRefresh";
import { useDeskEvents } from "./useDeskEvents";
import { useReservations } from "./useReservations";
import { usePageCatchUp } from "./usePageCatchUp";
import { useFeedbackSubmit } from "./useFeedbackSubmit";

export const CARD_UNDO_MS = 5000;

export function useBoardState(
  boardId: string,
  onLoaded: (board: Board) => void,
  onFocus?: (target: FocusTarget) => void,
  onWorkspaceChange?: (activity: BoardActivity | null) => void,
  workspacePalette?: Palette | null,
  onPaletteChange?: (palette: Palette) => void,
  liveTransport: LiveTransport = defaultLiveTransport(),
) {
  const client = useDeskClient(boardId);
  const { history, draft, liveBoard } = useVersionedBoard();
  const { historyRef, draftRef, setDraft } = liveBoard;
  const boardPalette = useBoardPalette(client, workspacePalette, onPaletteChange);
  const { palette, adoptServerPalette, choosePalette } = boardPalette;
  const workspaceRef = useRef(onWorkspaceChange);
  workspaceRef.current = onWorkspaceChange;
  const { agentWrites, glowAgentWrite, restartGlowAfterRead } = useAgentWriteGlow();

  const refreshRemoteRef = useRef<() => Promise<void>>(async () => undefined);
  const rereadBoard = useCallback(() => void refreshRemoteRef.current(), []);
  const canvas = useCanvasSaves(client, rereadBoard);
  const noteSaves = useNoteSaves(client, liveBoard, canvas);
  const remoteChanges = useRemoteChanges(liveBoard);
  const session: BoardSession = { ...liveBoard, client, canvas, noteSaves, remoteChanges };
  const boardEdits = useBoardEdits(session);
  const { applyAutoFitHeight, retryBlockedFits, flushAutoFits } = useAutoFitHeights(session, history.present);
  const cardDeletes = useCardDeletes(session, retryBlockedFits, rereadBoard);
  const { flushCardDeletes } = cardDeletes;
  const { readonly, reload, refreshRemote } = useBoardRefresh(session, boardPalette, restartGlowAfterRead);
  refreshRemoteRef.current = refreshRemote;
  const liveStatus = useDeskEvents(session, {
    liveTransport,
    reload,
    refreshRemote,
    adoptServerPalette,
    glowAgentWrite,
    onLoaded,
    onFocus,
    workspaceRef,
  });

  const reservations = useReservations(client, liveStatus.reservationRev);

  const { flushCanvas } = canvas;
  const { syncNote, endNoteEdit, flushNotes, persistNoteRef } = noteSaves;
  const flushPending = useCallback((keepalive: boolean) => {
    flushCanvas(keepalive);
    flushNotes(keepalive);
    flushAutoFits(keepalive);
  }, [flushAutoFits, flushCanvas, flushNotes]);
  usePageCatchUp({ client, flushPending, flushCardDeletes, rereadBoard, workspaceRef });
  const { settleNotes, sentTexts, submitFeedback } = useFeedbackSubmit(session, boardId, flushPending);

  const restoreSnapshot = useCallback(async (sha: string) => {
    flushCardDeletes();
    if (!(await settleNotes())) return null;
    const restored = await client.restoreBoard(sha);
    if (restored) await reload();
    return restored;
  }, [client, flushCardDeletes, reload, settleNotes]);

  const present = useCallback(() => historyRef.current.present, []);
  const draftNow = useCallback(() => draftRef.current, []);
  const persistNoteNow = useCallback((id: string) => void persistNoteRef.current(id, true), []);

  return {
    client,
    board: draft ?? history.present,
    present,
    draft: draftNow,
    setDraft,
    ...boardEdits,
    ...cardDeletes,
    ...liveStatus,
    canUndo: canUndo(history),
    canRedo: canRedo(history),
    draggingRef: remoteChanges.draggingRef,
    palette,
    choosePalette,
    readonly,
    agentWrites,
    reservations,
    syncNote,
    endNoteEdit,
    persistNoteNow,
    submitFeedback,
    sentTexts,
    applyAutoFitHeight,
    reload,
    restoreSnapshot,
    // why: the live stream never echoes this browser's own writes, so callers must refresh after one.
    refresh: refreshRemote,
  };
}
