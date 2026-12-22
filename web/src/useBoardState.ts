import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyEvent, removeCards } from "./engine/server-sync/applyDeskEvent";
import { boardRefresh, changedIncomingEdges } from "./engine/server-sync/boardRefresh";
import { isAgentEvent, CARD_EVENTS, focusTargetOf, type DeskEvent, type FocusTarget } from "./engine/server-sync/deskEvents";
import { mergeServerBoard } from "./engine/server-sync/boardMerge";
import { EMPTY_REMOTE_REBASE, recordRemoteBoardDiff, recordRemoteRefresh, type RemoteRebaseState } from "./engine/server-sync/remoteEpochs";
import { reconcileBoard, needsFullRebase } from "./engine/server-sync/boardRebase";
import { DeskClient, type SubmitFeedbackRequest } from "./engine/server-sync/deskClient";
import { hideStash, restoreStash, stashCards, type CardStash } from "./engine/cardStash";
import {
  canRedo,
  canUndo,
  commitVersioned,
  createVersionedHistory,
  mapVersioned,
  rebaseVersioned,
  replacePresent,
  stepVersioned,
  type VersionedHistory,
} from "./engine/boardHistory";
import { changedFrames } from "./engine/cardMoves";
import { AUTOFIT_SYNC_MS, autoFitTarget, isAutoHeight } from "./engine/sizing";
import { adoptServerMark, isLocalNoteId as isLocalId, keepLocalNotes, markRef } from "./engine/notes";
import { detachOrphanNotes, movedTargetNotes } from "./engine/noteFollowing";
import { loadSentTexts, saveSentTexts, submitScope } from "./engine/sentNotes";
import { targetLookup } from "./engine/noteTargetBounds";
import { resolveBindings, resolveBindingsFrom } from "./engine/followBindings";
import { boardActivityOf, type BoardActivity } from "./engine/workspace";
import { useAgentWriteGlow } from "./hooks/useAgentWriteGlow";
import { useBoardPalette } from "./hooks/useBoardPalette";
import { useCanvasSaves } from "./hooks/useCanvasSaves";
import { activeHost, defaultLiveTransport, notifyReady, type LiveTransport } from "./host";
import { type Board, type Card, type ConnectionStatus, type InkShape, type Mark, type SectionAnchor } from "./types";
import { PALETTES, type Palette } from "../../src/domain/board-values";

const EMPTY: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };
const EMPTY_IDS: ReadonlySet<string> = new Set();
const NOTE_SYNC_MS = 350;
const PENDING_CARD_PREFIX = "x-pending-";
const FOCUS_REFRESH_MS = 1000;
export const CARD_UNDO_MS = 5000;

const pinsToCanvas = (mark: Mark): boolean => {
  const kind = markRef(mark)?.kind;
  return kind === "shape" || kind === "frame";
};
const SETTLE_ROUNDS = 6;

export function useBoardState(
  boardId: string,
  onLoaded: (board: Board) => void,
  onFocus?: (target: FocusTarget) => void,
  onWorkspaceChange?: (activity: BoardActivity | null) => void,
  workspacePalette?: Palette | null,
  onPaletteChange?: (palette: Palette) => void,
  liveTransport: LiveTransport = defaultLiveTransport(),
) {
  const client = useMemo(() => {
    const next = new DeskClient(undefined, boardId);
    next.readonly = activeHost().readonly === true;
    return next;
  }, [boardId]);
  const [readonly, setReadonly] = useState(() => activeHost().readonly === true);
  const [history, setHistoryState] = useState<VersionedHistory<Board, RemoteRebaseState>>(
    () => createVersionedHistory(EMPTY, EMPTY_REMOTE_REBASE),
  );
  const historyRef = useRef(history);
  const [draft, setDraftState] = useState<Board | null>(null);
  const draftRef = useRef<Board | null>(null);
  const { palette, setPalette, adoptServerPalette, choosePalette } = useBoardPalette(client, workspacePalette, onPaletteChange);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [loaded, setLoaded] = useState(false);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [traceRev, setTraceRev] = useState(0);
  const draggingRef = useRef<ReadonlySet<string>>(new Set());
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  const focusRef = useRef(onFocus);
  focusRef.current = onFocus;
  const workspaceRef = useRef(onWorkspaceChange);
  workspaceRef.current = onWorkspaceChange;
  const { agentWrites, glowAgentWrite, restartGlowAfterRead } = useAgentWriteGlow();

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

  const noteDraftsRef = useRef(new Map<string, string>());
  const noteTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const failedNotesRef = useRef(new Set<string>());
  const creatingRef = useRef(new Set<string>());
  const failedCreatesRef = useRef(new Map<string, Mark>());
  const notePromisesRef = useRef(new Map<string, Promise<void>>());

  const rereadBoard = useCallback(() => void refreshRemoteRef.current(), []);
  const canvas = useCanvasSaves(client, rereadBoard);
  const { flushCanvas, scheduleCanvas } = canvas;

  const trackSave = useCallback((id: string, save: Promise<void>): Promise<void> => {
    const saves = notePromisesRef.current;
    saves.set(id, save);
    void save.finally(() => {
      if (saves.get(id) === save) saves.delete(id);
    });
    return save;
  }, []);

  const persistNote = useCallback((id: string, force = false, keepalive = false): Promise<void> => {
    const present = historyRef.current.present;
    const shown = present.marks.find((m) => m.id === id);
    const found = shown && shown.status !== "resolved" ? shown : failedCreatesRef.current.get(id);
    if (!client.online || !found?.note) return Promise.resolve();
    if (!keepalive && pinsToCanvas(found) && (canvas.hasUnsentEdits() || canvas.isSaveInFlight())) {
      flushCanvas(false);
      return trackSave(id, canvas.savesSettled().then(() => {
        if (canvas.lastSaveFailed()) {
          failedNotesRef.current.add(id);
          return;
        }
        return persistNoteRef.current(id, force);
      }));
    }
    const draft = noteDraftsRef.current.get(id);
    const mark: Mark = draft === undefined ? found : { ...found, note: { ...found.note, text: draft } };
    const ref = markRef(mark);
    const frame = ref ? targetLookup(present)(ref) : null;
    if (!isLocalId(id)) {
      const save = client.updateNote(mark, frame, keepalive).then((ok) => {
        if (ok) failedNotesRef.current.delete(id);
        else failedNotesRef.current.add(id);
      });
      return trackSave(id, save);
    }
    if (creatingRef.current.has(id)) return notePromisesRef.current.get(id) ?? Promise.resolve();
    if (!force && !mark.note?.text.trim()) return Promise.resolve();
    creatingRef.current.add(id);
    const create = client.postNote(mark, frame, keepalive).then((saved) => {
      creatingRef.current.delete(id);
      if (!saved) {
        failedNotesRef.current.add(id);
        failedCreatesRef.current.set(id, mark);
        return;
      }
      failedNotesRef.current.delete(id);
      const retried = failedCreatesRef.current.delete(id);
      const before = historyRef.current.present.marks.find((m) => m.id === id);
      const lateDraft = noteDraftsRef.current.get(id);
      noteDraftsRef.current.delete(id);
      clearTimeout(noteTimersRef.current.get(id));
      noteTimersRef.current.delete(id);
      if (!before || before.status === "resolved") void client.resolveMark(saved.id);
      if (!before) return undefined;
      setHistory(mapVersioned(historyRef.current, (b) => adoptServerMark(b, id, new Set(), saved)));
      if (draftRef.current) setDraft(adoptServerMark(draftRef.current, id, new Set(), saved));
      if (lateDraft !== undefined) noteDraftsRef.current.set(saved.id, lateDraft);
      const stale = retried || before.note !== found.note || (lateDraft !== undefined && lateDraft !== draft);
      return stale ? persistNoteRef.current(saved.id) : undefined;
    });
    return trackSave(id, create);
  }, [canvas, client, flushCanvas, setDraft, setHistory, trackSave]);
  const persistNoteRef = useRef(persistNote);
  persistNoteRef.current = persistNote;

  const syncNote = useCallback((id: string, text?: string) => {
    if (text !== undefined) noteDraftsRef.current.set(id, text);
    const timers = noteTimersRef.current;
    const pending = timers.get(id);
    if (pending !== undefined) clearTimeout(pending);
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        void persistNoteRef.current(id);
      }, NOTE_SYNC_MS),
    );
  }, []);

  const endNoteEdit = useCallback((id: string) => {
    if (noteDraftsRef.current.delete(id)) syncNote(id);
  }, [syncNote]);

  const pendingNoteIds = useCallback(
    (): ReadonlySet<string> => new Set([...failedNotesRef.current, ...noteTimersRef.current.keys(), ...noteDraftsRef.current.keys(), ...notePromisesRef.current.keys()]),
    [],
  );

  const syncChangedNotes = useCallback((prev: Board, next: Board) => {
    if (prev.marks === next.marks) return;
    const before = new Map(prev.marks.map((m) => [m.id, m.note]));
    for (const m of next.marks) {
      const was = before.get(m.id);
      if (!m.note || !before.has(m.id) || was === m.note) continue;
      if (was?.text !== m.note.text) noteDraftsRef.current.delete(m.id);
      syncNote(m.id);
    }
  }, [syncNote]);

  const syncFrames = useCallback((prev: Board, next: Board) => {
    for (const { card, zIndex, geomChanged } of changedFrames(prev, next)) {
      if (!card.id.startsWith(PENDING_CARD_PREFIX)) void client.patchFrame(card, zIndex, geomChanged);
    }
    if (prev.ink !== next.ink || prev.frames !== next.frames) scheduleCanvas(next);
    syncChangedNotes(prev, next);
    for (const id of movedTargetNotes(prev, next)) if (!isLocalId(id)) syncNote(id);
  }, [client, scheduleCanvas, syncChangedNotes, syncNote]);

  const commitBoard = useCallback((next: Board) => {
    const h = historyRef.current;
    const n = commitVersioned(h, resolveBindingsFrom(h.present, detachOrphanNotes(h.present, next)));
    if (n === h) return;
    setHistory(n);
    syncFrames(h.present, n.present);
  }, [setHistory, syncFrames]);

  const patchShapeAnchor = useCallback(
    (shapeId: string, cardId: string, sectionAnchor: SectionAnchor) => {
      const h = historyRef.current;
      if (!h.present.ink.some((s) => s.id === shapeId && s.cardId === cardId)) return;
      const nextPresent: Board = {
        ...h.present,
        ink: h.present.ink.map((s) => (s.id === shapeId && s.cardId === cardId ? { ...s, sectionAnchor } : s)),
      };
      setHistory(replacePresent(h, nextPresent));
      scheduleCanvas(nextPresent);
    },
    [scheduleCanvas, setHistory],
  );

  const fitShapes = useCallback(
    (fitted: readonly InkShape[]) => {
      const h = historyRef.current;
      const byId = new Map(fitted.map((s) => [s.id, s]));
      if (!h.present.ink.some((s) => byId.has(s.id))) return;
      const nextPresent = resolveBindingsFrom(h.present, { ...h.present, ink: h.present.ink.map((s) => byId.get(s.id) ?? s) });
      setHistory(replacePresent(h, nextPresent));
      scheduleCanvas(nextPresent);
    },
    [scheduleCanvas, setHistory],
  );

  const step = useCallback((dir: "undo" | "redo") => {
    const h = historyRef.current;
    const n = stepVersioned(h, dir, reconcileBoard);
    if (n === h) return;
    setHistory(n);
    syncFrames(h.present, n.present);
    for (const [to, edges] of changedIncomingEdges(h.present, n.present)) void client.patchIncomingEdges(to, edges);
  }, [client, setHistory, syncFrames]);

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
  useEffect(retryBlockedFits, [history.present.cards, history.present.frames, history.present.ink, history.present.primitives, retryBlockedFits]);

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
    void refreshRemoteRef.current();
    return true;
  }, [applyRemoteAll, scheduleCanvas]);

  const addTransientCard = useCallback((card: Card) => {
    applyRemoteLive((b) => (b.cards.some((c) => c.id === card.id) ? b : { ...b, cards: [...b.cards, card] }));
  }, [applyRemoteLive]);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const result = await client.loadBoard(signal);
    if (signal?.aborted) return result;
    if (!result.live && historyRef.current.present !== EMPTY) return result;
    setHistory(createVersionedHistory(resolveBindings(result.board), EMPTY_REMOTE_REBASE));
    canvas.setServerCanvas(result.board);
    if (result.palette) setPalette(result.palette);
    setReadonly(result.readonly);
    notifyReady();
    return result;
  }, [canvas, client, setHistory, setPalette]);

  const refreshInflightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const lastFocusRefreshRef = useRef(0);

  const refreshRemote = useCallback(async () => {
    const overtaken = (writes: number, seq: number, server: Board): boolean => {
      const latestSeq = historyRef.current.present.seq;
      return client.cardWriteCount !== writes || (latestSeq !== seq && server.seq < latestSeq);
    };
    const applyServerBoard = (server: Board, keepCanvas: boolean): void => {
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
      setHistory(replacePresent(h, nextPresent, nextRemote, hasDormant && nextRemote !== h.remote));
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
  }, [adoptServerPalette, applyRemoteAll, canvas, client, pendingNoteIds, restartGlowAfterRead, setDraft, setHistory]);

  const onEvent = useCallback((ev: DeskEvent) => {
    if (CARD_EVENTS.has(ev.type) && isAgentEvent(ev)) {
      const id = ev.data.cardId ?? ev.data.id;
      if (typeof id === "string" && id !== "") glowAgentWrite(id);
    }
    if (ev.type === "workspace.updated") {
      workspaceRef.current?.(boardActivityOf(ev));
      return;
    }
    if (ev.type === "trace.updated") {
      setTraceRev((n) => n + 1);
      return;
    }
    if (ev.type === "viewport.focus") {
      const target = focusTargetOf(ev);
      if (target) focusRef.current?.(target);
      return;
    }
    if ((ev.type === "board.palette" || ev.type === "palette.changed") && PALETTES.includes(ev.data.palette as Palette)) {
      adoptServerPalette(ev.data.palette as Palette);
      return;
    }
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
  }, [adoptServerPalette, applyRemoteLive, glowAgentWrite, pendingNoteIds, refreshRemote]);

  const onReconnect = useCallback(() => {
    for (const m of historyRef.current.present.marks) if (isLocalId(m.id)) persistNoteRef.current(m.id);
    for (const id of failedCreatesRef.current.keys()) void persistNoteRef.current(id);
    void refreshRemote();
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
      loadedRef.current(board);
      stop = client.subscribe(board.seq, onEvent, setStatus, onReconnect, liveTransport);
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [client, onEvent, onReconnect, reload, liveTransport]);

  const flushPending = useCallback((keepalive: boolean) => {
    flushCanvas(keepalive);
    const timers = noteTimersRef.current;
    for (const [id, timer] of timers) {
      clearTimeout(timer);
      timers.delete(id);
      void persistNoteRef.current(id, false, keepalive);
    }
    for (const id of [...autoFitOwedRef.current.keys()]) sendAutoFit(id, keepalive);
  }, [flushCanvas, sendAutoFit]);
  const flushRef = useRef(flushPending);
  flushRef.current = flushPending;

  const flushDeletesRef = useRef(flushCardDeletes);
  flushDeletesRef.current = flushCardDeletes;

  const refreshRemoteRef = useRef(refreshRemote);
  refreshRemoteRef.current = refreshRemote;

  useEffect(() => {
    const catchUp = (): void => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < FOCUS_REFRESH_MS) return;
      lastFocusRefreshRef.current = now;
      void refreshRemoteRef.current();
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
  }, [client]);

  const settleNotes = useCallback(async (requested?: readonly string[]): Promise<boolean> => {
    const targeted = (mark: Mark) => !requested || requested.includes(mark.id) || (mark.clientKey !== undefined && requested.includes(mark.clientKey));
    const unsaved = (mark: Mark) => mark.status === "open" && targeted(mark) && failedNotesRef.current.has(mark.id);
    canvas.retryFailedSave();
    for (const mark of historyRef.current.present.marks) {
      if (unsaved(mark) && !isLocalId(mark.id) && !noteTimersRef.current.has(mark.id) && !notePromisesRef.current.has(mark.id)) {
        void persistNoteRef.current(mark.id);
      }
    }
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      flushRef.current(false);
      for (const m of historyRef.current.present.marks) {
        if (isLocalId(m.id) && targeted(m) && !notePromisesRef.current.has(m.id)) void persistNoteRef.current(m.id);
      }
      await Promise.all([canvas.savesSettled(), ...notePromisesRef.current.values()]);
      if (noteTimersRef.current.size === 0 && notePromisesRef.current.size === 0 && !canvas.hasUnsentEdits()) {
        return !canvas.lastSaveFailed() && !historyRef.current.present.marks.some(unsaved);
      }
    }
    return false;
  }, [canvas]);

  const restoreSnapshot = useCallback(async (sha: string) => {
    flushDeletesRef.current();
    if (!(await settleNotes())) return null;
    const restored = await client.restoreBoard(sha);
    if (restored) await reload();
    return restored;
  }, [client, reload, settleNotes]);

  const [sentTexts, setSentTexts] = useState<ReadonlyMap<string, string>>(() => loadSentTexts(boardId));
  const sentTextsRef = useRef(sentTexts);
  sentTextsRef.current = sentTexts;

  const submitFeedback = useCallback(
    async (req: SubmitFeedbackRequest = {}) => {
      if (!client.online) return null;
      if (!(await settleNotes(req.markIds))) return null;
      const { marks, seq } = historyRef.current.present;
      const scope = submitScope(req.markIds, marks);
      if (scope.kind === "none") return { seq, submittedAt: "", markIds: [], count: 0 };
      const sent = new Map(marks.map((m) => [m.id, noteDraftsRef.current.get(m.id) ?? m.note?.text ?? ""]));
      const ids = scope.kind === "marks" ? scope.ids : marks.filter(m => !m.submittedAt && m.status === "open" && m.authorKind !== "agent").map(m => m.id);
      const result = await client.submitFeedback(
        scope.kind === "marks" ? { ...req, markIds: scope.ids } : req,
        JSON.stringify(ids.map(id => [id, sent.get(id)])),
      );
      if (!result) return null;
      const submitted = new Set(result.markIds);
      const stamp = (b: Board): Board => {
        let changed = false;
        const marks = b.marks.map((m) => {
          if (!submitted.has(m.id) || m.submittedAt === result.submittedAt) return m;
          changed = true;
          return { ...m, submittedAt: result.submittedAt };
        });
        return changed ? { ...b, marks } : b;
      };
      setHistory(mapVersioned(historyRef.current, stamp));
      if (draftRef.current) setDraft(stamp(draftRef.current));
      const remembered = new Map<string, string>();
      for (const { id } of historyRef.current.present.marks) {
        const text = submitted.has(id) ? sent.get(id) : sentTextsRef.current.get(id);
        if (text !== undefined) remembered.set(id, text);
      }
      sentTextsRef.current = remembered;
      setSentTexts(remembered);
      saveSentTexts(boardId, remembered);
      return result;
    },
    [boardId, client, setDraft, setHistory, settleNotes],
  );

  const tagMarkInk = useCallback(
    (shapeIds: ReadonlySet<string>, markId: string) => {
      const tag = (b: Board): Board =>
        b.ink.some((s) => shapeIds.has(s.id) && s.markId !== markId) ? { ...b, ink: b.ink.map((s) => (shapeIds.has(s.id) ? { ...s, markId } : s)) } : b;
      setHistory(mapVersioned(historyRef.current, tag));
      if (draftRef.current) setDraft(tag(draftRef.current));
      scheduleCanvas(historyRef.current.present);
    },
    [scheduleCanvas, setDraft, setHistory],
  );

  const present = useCallback(() => historyRef.current.present, []);
  const draftNow = useCallback(() => draftRef.current, []);
  const undoStep = useCallback(() => step("undo"), [step]);
  const redoStep = useCallback(() => step("redo"), [step]);
  const persistNoteNow = useCallback((id: string) => void persistNoteRef.current(id, true), []);

  return {
    client,
    board: draft ?? history.present,
    present,
    draft: draftNow,
    setDraft,
    commitBoard,
    patchShapeAnchor,
    fitShapes,
    undo: undoStep,
    redo: redoStep,
    canUndo: canUndo(history),
    canRedo: canRedo(history),
    draggingRef,
    palette,
    choosePalette,
    status,
    loaded,
    pendingWrites,
    readonly,
    traceRev,
    agentWrites,
    syncNote,
    endNoteEdit,
    persistNoteNow,
    submitFeedback,
    sentTexts,
    tagMarkInk,
    applyAutoFitHeight,
    deleteCards,
    deleteCardsLater,
    flushCardDeletes,
    restoreCards,
    addTransientCard,
    reload,
    restoreSnapshot,
    // why: the live stream never echoes this browser's own writes, so callers must refresh after one.
    refresh: refreshRemote,
  };
}
