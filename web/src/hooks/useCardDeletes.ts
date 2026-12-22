import { useCallback } from "react";
import { removeCards } from "../engine/server-sync/applyDeskEvent";
import { restoreStash, stashCards } from "../engine/cardStash";
import type { Board } from "../types";
import { PENDING_CARD_PREFIX } from "../engine/pendingCards";
import type { BoardSession } from "./boardSession";

export function useCardDeletes(session: BoardSession, retryBlockedFits: () => void, rereadBoard: () => void) {
  const { client, historyRef } = session;
  const { scheduleCanvas } = session.canvas;
  const { syncChangedNotes } = session.noteSaves;
  const { stashRef, applyRemoteAll } = session.remoteChanges;

  const deleteCards = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const before = historyRef.current.present;
    applyRemoteAll((b) => removeCards(b, ids));
    syncChangedNotes(before, historyRef.current.present);
    for (const id of ids) if (!id.startsWith(PENDING_CARD_PREFIX)) void client.deleteCard(id);
  }, [applyRemoteAll, client, syncChangedNotes]);

  const flushCardDeletes = useCallback(() => {
    const stash = stashRef.current;
    if (!stash) return;
    stashRef.current = null;
    for (const id of stash.ids) if (!id.startsWith(PENDING_CARD_PREFIX)) void client.deleteCard(id);
    retryBlockedFits();
  }, [client, retryBlockedFits]);

  const deleteCardsLater = useCallback((from: Board, ids: ReadonlySet<string>) => {
    flushCardDeletes();
    const stash = stashCards(from, ids);
    if (!stash) return;
    stashRef.current = stash;
    const before = historyRef.current.present;
    applyRemoteAll((b) => b);
    syncChangedNotes(before, historyRef.current.present);
  }, [applyRemoteAll, flushCardDeletes, syncChangedNotes]);

  const restoreCards = useCallback((): boolean => {
    const stash = stashRef.current;
    if (!stash) return false;
    stashRef.current = null;
    applyRemoteAll((b) => restoreStash(b, stash));
    if (stash.bindings.size > 0) scheduleCanvas(historyRef.current.present);
    rereadBoard();
    return true;
  }, [applyRemoteAll, rereadBoard, scheduleCanvas]);

  return { deleteCards, flushCardDeletes, deleteCardsLater, restoreCards };
}
