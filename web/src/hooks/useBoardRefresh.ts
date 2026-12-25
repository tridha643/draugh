import { useCallback, useRef, useState } from "react";
import { boardRefresh } from "../engine/server-sync/boardRefresh";
import { mergeServerBoard } from "../engine/server-sync/boardMerge";
import { EMPTY_REMOTE_REBASE, recordRemoteRefresh } from "../engine/server-sync/remoteEpochs";
import { needsFullRebase } from "../engine/server-sync/boardRebase";
import { hideStash } from "../engine/cardStash";
import { createVersionedHistory, replacePresent } from "../engine/boardHistory";
import { detachOrphanNotes } from "../engine/noteFollowing";
import { resolveBindings, resolveBindingsFrom } from "../engine/followBindings";
import { activeHost, notifyReady } from "../host";
import type { Board } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { EMPTY_BOARD } from "../engine/sampleBoard";
import type { BoardSession } from "./boardSession";

export function useBoardRefresh(
  session: BoardSession,
  { setPalette, adoptServerPalette }: Record<"setPalette" | "adoptServerPalette", (palette: Palette) => void>,
  restartGlowAfterRead: () => void,
) {
  const { client, canvas, historyRef, draftRef, setHistory, setDraft } = session;
  const { pendingNoteIds } = session.noteSaves;
  const { draggingRef, stashRef, applyRemoteAll } = session.remoteChanges;
  const [readonly, setReadonly] = useState(() => activeHost().readonly === true);

  const resetBoard = useCallback((board: Board, locked: boolean) => {
    setDraft(null);
    setHistory(createVersionedHistory(resolveBindings(board), EMPTY_REMOTE_REBASE));
    canvas.setServerCanvas(board);
    setReadonly(locked);
  }, [canvas, setDraft, setHistory]);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const result = await client.loadBoard(signal);
    if (signal?.aborted) return result;
    if (!result.live && historyRef.current.present !== EMPTY_BOARD) return result;
    resetBoard(result.board, result.readonly);
    if (result.palette) setPalette(result.palette);
    notifyReady();
    return result;
  }, [client, resetBoard, setPalette]);

  const refreshInflightRef = useRef(false);
  const refreshQueuedRef = useRef(false);

  const refreshRemote = useCallback(async () => {
    const overtaken = (writes: number, seq: number, server: Board): boolean => {
      const latestSeq = historyRef.current.present.seq;
      return client.cardWriteCount !== writes || (latestSeq !== seq && server.seq < latestSeq);
    };
    const applyServerBoard = (server: Board, keepCanvas: boolean): void => {
      if (client.readonly) return resetBoard(server, true);
      const synced = canvas.serverCanvas();
      const h = historyRef.current;
      const dragging = draggingRef.current;
      const pendingNotes = pendingNoteIds();
      const stash = stashRef.current;
      const merged = hideStash(
        mergeServerBoard(h.present, server, dragging, keepCanvas ? "local" : "server", pendingNotes),
        stash,
      );
      if (!keepCanvas) canvas.setServerCanvas(server);
      if (needsFullRebase(h.present, merged)) {
        applyRemoteAll(boardRefresh(h.present, synced, server, keepCanvas, dragging, pendingNotes));
        return;
      }
      const nextPresent = resolveBindingsFrom(h.present, detachOrphanNotes(h.present, merged));
      const hasDormant = h.past.length > 0 || h.future.length > 0;
      const nextVersion = hasDormant ? h.version + 1 : h.version;
      const nextRemote = hasDormant
        ? recordRemoteRefresh(h.remote, nextVersion, h.present, synced, server, merged, keepCanvas, pendingNotes)
        : h.remote;
      setHistory(replacePresent(h, nextPresent, nextRemote, nextRemote !== h.remote));
      if (draftRef.current) {
        const d = draftRef.current;
        const refresh = boardRefresh(h.present, synced, server, keepCanvas, dragging, pendingNotes);
        setDraft(resolveBindingsFrom(d, detachOrphanNotes(d, hideStash(refresh(d), stash))));
      }
    };
    if (refreshInflightRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshInflightRef.current = true;
    try {
      do {
        refreshQueuedRef.current = false;
        await client.cardWritesSettled();
        const writes = client.cardWriteCount;
        const canvasSaves = canvas.saveCount();
        const { seq } = historyRef.current.present;
        const result = await client.loadBoard();
        if (!result.live) continue;
        if (overtaken(writes, seq, result.board)) {
          refreshQueuedRef.current = true;
          continue;
        }
        applyServerBoard(result.board, canvas.keepLocalCanvas(canvasSaves, result.board));
        canvas.rereadMissedCanvas();
        if (result.palette) adoptServerPalette(result.palette);
        restartGlowAfterRead();
      } while (refreshQueuedRef.current);
    } finally {
      refreshInflightRef.current = false;
    }
  }, [adoptServerPalette, applyRemoteAll, canvas, client, pendingNoteIds, resetBoard, restartGlowAfterRead, setDraft, setHistory]);

  return { readonly, reload, refreshRemote };
}
