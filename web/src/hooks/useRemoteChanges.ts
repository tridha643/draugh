import { useCallback, useRef } from "react";
import type { DeskEvent } from "../engine/server-sync/deskEvents";
import { EMPTY_REMOTE_REBASE, recordRemoteBoardDiff } from "../engine/server-sync/remoteEpochs";
import { reconcileBoard, needsFullRebase } from "../engine/server-sync/boardRebase";
import { hideStash, type CardStash } from "../engine/cardStash";
import { rebaseVersioned, replacePresent } from "../engine/boardHistory";
import { detachOrphanNotes } from "../engine/noteFollowing";
import { resolveBindingsFrom } from "../engine/followBindings";
import type { Board, Card } from "../types";
import type { LiveBoard } from "./useVersionedBoard";

const EMPTY_IDS: ReadonlySet<string> = new Set();

export function useRemoteChanges(liveBoard: LiveBoard) {
  const { historyRef, draftRef, setHistory, setDraft } = liveBoard;
  const draggingRef = useRef<ReadonlySet<string>>(new Set());
  const stashRef = useRef<CardStash | null>(null);

  const applyRemoteAll = useCallback((fn: (b: Board) => Board) => {
    const stash = stashRef.current;
    const settle = (b: Board): Board => resolveBindingsFrom(b, detachOrphanNotes(b, hideStash(fn(b), stash)));
    setHistory(rebaseVersioned(historyRef.current, settle, reconcileBoard, EMPTY_REMOTE_REBASE));
    if (draftRef.current) setDraft(settle(draftRef.current));
  }, [setDraft, setHistory]);

  const applyRemoteLive = useCallback((fn: (b: Board) => Board, pendingNotes = EMPTY_IDS, ev?: DeskEvent) => {
    const h = historyRef.current;
    const stash = stashRef.current;
    const merged = hideStash(fn(h.present), stash);
    if (needsFullRebase(h.present, merged, ev, draggingRef.current)) {
      applyRemoteAll(fn);
      return;
    }
    const nextPresent = resolveBindingsFrom(h.present, detachOrphanNotes(h.present, merged));
    const hasDormant = h.past.length > 0 || h.future.length > 0;
    const nextVersion = hasDormant ? h.version + 1 : h.version;
    const nextRemote = hasDormant
      ? recordRemoteBoardDiff(h.remote, nextVersion, h.present, merged, pendingNotes)
      : h.remote;
    setHistory(replacePresent(h, nextPresent, nextRemote, hasDormant && nextRemote !== h.remote));
    if (draftRef.current) {
      const d = draftRef.current;
      setDraft(resolveBindingsFrom(d, detachOrphanNotes(d, hideStash(fn(d), stash))));
    }
  }, [applyRemoteAll, setDraft, setHistory]);

  const addTransientCard = useCallback((card: Card) => {
    applyRemoteLive((b) => (b.cards.some((c) => c.id === card.id) ? b : { ...b, cards: [...b.cards, card] }));
  }, [applyRemoteLive]);

  return { draggingRef, stashRef, applyRemoteAll, applyRemoteLive, addTransientCard };
}

export type RemoteChanges = ReturnType<typeof useRemoteChanges>;
