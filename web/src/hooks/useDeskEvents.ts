import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { applyEvent } from "../engine/server-sync/applyDeskEvent";
import { isAgentEvent, CARD_EVENTS, focusTargetOf, type DeskEvent, type FocusTarget } from "../engine/server-sync/deskEvents";
import { DeskClient } from "../engine/server-sync/deskClient";
import { isLocalNoteId as isLocalId, keepLocalNotes } from "../engine/notes";
import { boardActivityOf, type BoardActivity } from "../engine/workspace";
import type { LiveTransport } from "../host";
import type { Board, ConnectionStatus } from "../types";
import { PALETTES, type Palette } from "../../../src/domain/board-values";
import type { BoardSession } from "./boardSession";

const VIEWER_HINTS: ReadonlySet<string> = new Set(["viewport.focus", "pen.explain"]);

const agentWrittenCard = (ev: DeskEvent): string | null => {
  if (!CARD_EVENTS.has(ev.type) || !isAgentEvent(ev)) return null;
  const id = ev.data.cardId ?? ev.data.id;
  return typeof id === "string" && id !== "" ? id : null;
};

const changedPalette = (ev: DeskEvent): Palette | null => {
  if (ev.type !== "board.palette" && ev.type !== "palette.changed") return null;
  return PALETTES.find((palette) => palette === ev.data.palette) ?? null;
};

interface DeskEventOptions {
  liveTransport: LiveTransport;
  reload: (signal?: AbortSignal) => ReturnType<DeskClient["loadBoard"]>;
  refreshRemote: () => Promise<void>;
  adoptServerPalette: (palette: Palette) => void;
  glowAgentWrite: (cardId: string) => void;
  onLoaded: (board: Board) => void;
  onFocus: ((target: FocusTarget) => void) | undefined;
  workspaceRef: RefObject<((activity: BoardActivity | null) => void) | undefined>;
}

export function useDeskEvents(session: BoardSession, {
  liveTransport,
  reload,
  refreshRemote,
  adoptServerPalette,
  glowAgentWrite,
  onLoaded,
  onFocus,
  workspaceRef,
}: DeskEventOptions) {
  const { client, historyRef } = session;
  const { failedCreatesRef, persistNoteRef, pendingNoteIds } = session.noteSaves;
  const { draggingRef, applyRemoteLive } = session.remoteChanges;
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [loaded, setLoaded] = useState(false);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [traceRev, setTraceRev] = useState(0);
  const [reservationRev, setReservationRev] = useState(0);
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  const focusRef = useRef(onFocus);
  focusRef.current = onFocus;

  const applyBoardEvent = useCallback((ev: DeskEvent) => {
    const h = historyRef.current;
    const dragging = draggingRef.current;
    const applied = applyEvent(h.present, ev, dragging);
    if (applied === null) {
      void refreshRemote();
      return;
    }
    const pendingNotes = pendingNoteIds();
    applyRemoteLive(
      (b) => keepLocalNotes(b, b === h.present ? applied : applyEvent(b, ev, dragging) ?? b, pendingNotes),
      pendingNotes,
      ev,
    );
    client.layout.advance(historyRef.current.present.seq);
  }, [applyRemoteLive, client, draggingRef, historyRef, pendingNoteIds, refreshRemote]);

  const onEvent = useCallback((ev: DeskEvent) => {
    const written = agentWrittenCard(ev);
    if (written !== null) glowAgentWrite(written);
    if (ev.type === "workspace.updated") {
      workspaceRef.current?.(boardActivityOf(ev));
      return;
    }
    const setRev = new Map([["trace.updated", setTraceRev], ["reservation.updated", setReservationRev]]).get(ev.type);
    if (setRev) {
      setRev((n) => n + 1);
      return;
    }
    if (VIEWER_HINTS.has(ev.type)) {
      const target = focusTargetOf(ev);
      if (target) focusRef.current?.(target);
      return;
    }
    const palette = changedPalette(ev);
    if (palette !== null) {
      adoptServerPalette(palette);
      return;
    }
    applyBoardEvent(ev);
  }, [adoptServerPalette, applyBoardEvent, glowAgentWrite, workspaceRef]);

  const onReconnect = useCallback(() => {
    for (const m of historyRef.current.present.marks) if (isLocalId(m.id)) persistNoteRef.current(m.id);
    for (const id of failedCreatesRef.current.keys()) void persistNoteRef.current(id);
    void refreshRemote();
    setReservationRev((n) => n + 1);
    workspaceRef.current?.(null);
  }, [refreshRemote]);

  useEffect(() => {
    client.onPending = setPendingWrites;
    return () => {
      client.onPending = null;
    };
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    let stop = (): void => undefined;
    void reload(controller.signal).then(({ board }) => {
      if (controller.signal.aborted) return;
      setLoaded(true);
      setReservationRev((n) => n + 1);
      loadedRef.current(board);
      stop = client.subscribe(board.seq, onEvent, setStatus, onReconnect, liveTransport);
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [client, onEvent, onReconnect, reload, liveTransport]);

  return { status, loaded, pendingWrites, traceRev, reservationRev };
}
