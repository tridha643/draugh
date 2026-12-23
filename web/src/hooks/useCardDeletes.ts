import { useCallback } from "react";
import { removeCards } from "../engine/server-sync/applyDeskEvent";
import { restoreStash, stashCards } from "../engine/cardStash";
import type { Board, Card } from "../types";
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
    for (const card of before.cards) if (ids.has(card.id) && !card.transient) void client.deleteCard(card.id);
  }, [applyRemoteAll, client, syncChangedNotes]);

  const finishTransientCard = (id: string) => {
    const stash = stashRef.current;
    const matches = (card: Card) => card.id === id && card.transient;
    if (stash?.cards.some(matches)) {
      stashRef.current = stash.without(id);
      retryBlockedFits();
      rereadBoard();
    } else if (historyRef.current.present.cards.some(matches)) deleteCards(new Set([id]));
  };

  const flushCardDeletes = useCallback(() => {
    const stash = stashRef.current;
    if (!stash) return;
    stashRef.current = null;
    for (const card of stash.cards) if (!card.transient) void client.deleteCard(card.id);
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

  return { deleteCards, finishTransientCard, flushCardDeletes, deleteCardsLater, restoreCards };
}
