import { useCallback, useEffect, useRef } from "react";
import { AUTOFIT_SYNC_MS, autoFitTarget, isAutoHeight } from "../engine/sizing";
import type { Board, Card } from "../types";
import { PENDING_CARD_PREFIX } from "../engine/pendingCards";
import type { BoardSession } from "./boardSession";

export function useAutoFitHeights(session: BoardSession, shown: Board) {
  const { client, historyRef, draftRef } = session;
  const { scheduleCanvas } = session.canvas;
  const { draggingRef, stashRef, applyRemoteAll } = session.remoteChanges;
  const autoFitOwedRef = useRef(new Map<string, number>());
  const autoFitTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const blockedFitsRef = useRef(new Map<string, { rev: number; width: number; measuredH: number }>());

  const sendAutoFit = useCallback((id: string, keepalive: boolean) => {
    const timers = autoFitTimersRef.current;
    clearTimeout(timers.get(id));
    timers.delete(id);
    const h = autoFitOwedRef.current.get(id);
    autoFitOwedRef.current.delete(id);
    if (h === undefined || !client.online || id.startsWith(PENDING_CARD_PREFIX)) return;
    const card = historyRef.current.present.cards.find((c) => c.id === id);
    if (card && isAutoHeight(card) && card.frame.h === h) void client.patchAutoFitHeight(id, h, keepalive);
  }, [client]);

  const applyAutoFitHeight = useCallback((id: string, measuredH: number) => {
    const layout = draftRef.current ?? historyRef.current.present;
    const card = layout.cards.find((c) => c.id === id);
    if (!card) return;
    const stash = stashRef.current;
    const fit = (c: Card, b: Board) => autoFitTarget(c, measuredH, stash ? { ...b, cards: [...b.cards, ...stash.cards] } : b);
    const h = fit(card, layout);
    if (h !== autoFitTarget(card, measuredH)) {
      blockedFitsRef.current.set(id, { rev: card.rev, width: card.frame.w, measuredH });
    } else blockedFitsRef.current.delete(id);
    if (h === null) return;
    const inkBefore = historyRef.current.present.ink;
    applyRemoteAll((b) => {
      let changed = false;
      const cards = b.cards.map((c) => {
        if (c.id !== id) return c;
        const height = fit(c, b);
        if (height === null) return c;
        changed = true;
        return { ...c, frame: { ...c.frame, h: height } };
      });
      return changed ? { ...b, cards } : b;
    });
    const present = historyRef.current.present;
    if (present.ink !== inkBefore) scheduleCanvas(present);
    autoFitOwedRef.current.set(id, h);
    const timers = autoFitTimersRef.current;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => sendAutoFit(id, false), AUTOFIT_SYNC_MS));
  }, [applyRemoteAll, scheduleCanvas, sendAutoFit]);

  const retryBlockedFits = useCallback(() => {
    for (const [id, fit] of blockedFitsRef.current) {
      const card = historyRef.current.present.cards.find((c) => c.id === id);
      if (!card || card.rev !== fit.rev || card.frame.w !== fit.width || !isAutoHeight(card)) {
        blockedFitsRef.current.delete(id);
      } else if (!draggingRef.current.has(id)) applyAutoFitHeight(id, fit.measuredH);
    }
  }, [applyAutoFitHeight]);
  useEffect(retryBlockedFits, [shown.cards, shown.frames, shown.ink, shown.primitives, retryBlockedFits]);

  const flushAutoFits = useCallback((keepalive: boolean) => {
    for (const id of [...autoFitOwedRef.current.keys()]) sendAutoFit(id, keepalive);
  }, [sendAutoFit]);

  return { applyAutoFitHeight, retryBlockedFits, flushAutoFits };
}
