import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyEvent,
  boardRefresh,
  canvasChanges,
  CARD_EVENTS,
  changedIncomingEdges,
  DeskClient,
  EMPTY_REMOTE_REBASE,
  focusTargetOf,
  isAgentEvent,
  mergeServerBoard,
  reconcileBoard,
  recordRemoteBoardDiff,
  recordRemoteRefresh,
  removeCards,
  needsFullRebase,
  sameCanvas,
  type DeskEvent,
  type FocusTarget,
  type RemoteRebaseState,
  type SubmitFeedbackRequest,
} from "./engine/boardSync";
import { AGENT_WRITE_GLOW_MS } from "./engine/agentWorking";
import { hideStash, restoreStash, stashCards, type CardStash } from "./engine/cardStash";
import {
  canRedo,
  canUndo,
  changedFrames,
  commitVersioned,
  createVersionedHistory,
  mapVersioned,
  rebaseVersioned,
  replacePresent,
  stepVersioned,
  type VersionedHistory,
} from "./engine/interaction";
import { AUTOFIT_SYNC_MS, autoFitTarget, isAutoHeight } from "./engine/sizing";
import {
  adoptServerMark,
  detachOrphanNotes,
  isLocalNoteId as isLocalId,
  keepLocalNotes,
  loadSentTexts,
  markRef,
  movedTargetNotes,
  saveSentTexts,
  submitScope,
  targetLookup,
} from "./engine/notes";
import { resolveBindings, resolveBindingsFrom } from "./engine/snap";
import { boardActivityOf, type BoardActivity } from "./engine/workspace";
import { activeHost, applyPalette, defaultLiveTransport, notifyReady, type LiveTransport } from "./host";
import { postPalette } from "./primitives/ArtifactCard";
import { PALETTES, type Board, type Card, type ConnectionStatus, type InkShape, type Mark, type Palette, type SectionAnchor } from "./types";

const EMPTY: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };
const EMPTY_IDS: ReadonlySet<string> = new Set();
const PALETTE_KEY = "desk.palette";
/** Quiet period before a sticky-note edit (typing, drag, tone) is sent as `PATCH /v1/marks/:id`. */
const NOTE_SYNC_MS = 350;
/** Quiet period before human ink / frame edits are sent as one `PUT /v1/board/canvas`. */
const CANVAS_SYNC_MS = 200;
/** Browsers cap the summed body of in-flight `keepalive` requests at 64 KiB; bigger saves use a plain fetch. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;
const PENDING_CARD_PREFIX = "x-pending-";
/** Minimum interval between focus/visibility catch-up refreshes. */
const FOCUS_REFRESH_MS = 1000;
/** How long a card delete's Undo toast lasts; when it times out, `flushCardDeletes` sends the `DELETE /v1/cards/:id`. */
export const CARD_UNDO_MS = 5000;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Notes pinned to human ink or frames wait for the canvas save, so the server can find their object. */
const pinsToCanvas = (mark: Mark): boolean => {
  const kind = markRef(mark)?.kind;
  return kind === "shape" || kind === "frame";
};
/** Rounds of flush-and-wait a submit gives note saves that queue further saves (a canvas PUT, then a POST, then a PATCH). */
const SETTLE_ROUNDS = 6;

function storedPalette(): Palette {
  try {
    const v = localStorage.getItem(PALETTE_KEY);
    return PALETTES.includes(v as Palette) ? (v as Palette) : "night";
  } catch {
    return "night";
  }
}

/**
 * Board state: an undoable snapshot stack plus a transient `draft` used mid-gesture.
 * Remote SSE patches are rebased into every snapshot so ⌘Z never reverts an agent's work,
 * and they skip x/y for whatever card is being dragged right now.
 */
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
  const [palette, setPaletteState] = useState<Palette>(() => workspacePalette ?? storedPalette());
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  /** False until the first `GET /v1/board` settles, so an unloaded board is never mistaken for an empty one. */
  const [loaded, setLoaded] = useState(false);
  /** Writes waiting in the client's outbox for the server to come back. */
  const [pendingWrites, setPendingWrites] = useState(0);
  const [traceRev, setTraceRev] = useState(0);
  const draggingRef = useRef<ReadonlySet<string>>(new Set());
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  const focusRef = useRef(onFocus);
  focusRef.current = onFocus;
  const workspaceRef = useRef(onWorkspaceChange);
  workspaceRef.current = onWorkspaceChange;
  const paletteChangeRef = useRef(onPaletteChange);
  paletteChangeRef.current = onPaletteChange;
  /** Cards an agent wrote in the last `AGENT_WRITE_GLOW_MS`; SSE never echoes this browser's own writes. */
  const [agentWrites, setAgentWrites] = useState<ReadonlySet<string>>(() => new Set());
  const glowTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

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
  /** Local notes whose create failed. The server may still have saved them, so one discarded since is retried to resolve it. */
  const failedCreatesRef = useRef(new Map<string, Mark>());
  const notePromisesRef = useRef(new Map<string, Promise<void>>());

  /** Human canvas save state: the newest ink/frames, whether they still need a PUT, and how many PUTs are in flight. */
  const canvasLatestRef = useRef<Pick<Board, "ink" | "frames">>(EMPTY);
  const canvasFailedRef = useRef(false);
  const canvasDirtyRef = useRef(false);
  const canvasInflightRef = useRef(0);
  const canvasTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasChainRef = useRef<Promise<void>>(Promise.resolve());
  /** The canvas the server holds as far as this browser knows (loaded or last saved). */
  const syncedCanvasRef = useRef<Pick<Board, "ink" | "frames">>(EMPTY);
  /** Shapes and frames whose last save failed or may land late; the next save sends them again. */
  const resendCanvasRef = useRef(new Set<string>());
  /** Goes up when a canvas save starts or ends, so a Board read can tell that one ran beside it. */
  const canvasSavesRef = useRef(0);
  /** A Board read left its canvas out because of a save, so the Board is read again once saves are done. */
  const canvasMissedRef = useRef(false);

  const canvasBusy = useCallback(() => canvasFailedRef.current || canvasDirtyRef.current || canvasInflightRef.current > 0, []);

  const readMissedCanvas = useCallback(() => {
    if (!canvasMissedRef.current || canvasBusy()) return;
    canvasMissedRef.current = false;
    void refreshRemoteRef.current();
  }, [canvasBusy]);

  /** Sends the canvas changes now. Saves go one at a time, except that a closing page also sends its changes at once. */
  const flushCanvas = useCallback((keepalive: boolean) => {
    if (canvasTimerRef.current !== null) clearTimeout(canvasTimerRef.current);
    canvasTimerRef.current = null;
    if (!canvasDirtyRef.current) return;
    canvasDirtyRef.current = false;
    const queued = canvasInflightRef.current > 0;
    canvasInflightRef.current += 1;
    canvasSavesRef.current += 1;
    const put = () => {
      const latest = canvasLatestRef.current;
      const changes = canvasChanges(syncedCanvasRef.current, latest, resendCanvasRef.current);
      if (!changes) return { latest, ids: [], saved: Promise.resolve(true) };
      const body = JSON.stringify(changes);
      const ids = [...changes.upsertShapes, ...changes.upsertFrames].map((item) => item.id).concat(changes.deleteShapeIds, changes.deleteFrameIds);
      return { latest, ids, saved: client.saveCanvas(body, keepalive && byteLength(body) < KEEPALIVE_MAX_BYTES) };
    };
    const send = async (resend: readonly string[] = []): Promise<void> => {
      for (const id of resend) resendCanvasRef.current.add(id);
      const { latest, ids, saved } = put();
      const ok = await saved;
      canvasInflightRef.current -= 1;
      canvasSavesRef.current += 1;
      canvasFailedRef.current = !ok;
      if (ok) {
        syncedCanvasRef.current = latest;
        resendCanvasRef.current.clear();
      } else for (const id of ids) resendCanvasRef.current.add(id);
      readMissedCanvas();
    };
    if (!queued) canvasChainRef.current = send();
    else if (!keepalive) canvasChainRef.current = canvasChainRef.current.then(() => send());
    else {
      const early = put();
      canvasChainRef.current = Promise.all([canvasChainRef.current, early.saved]).then(() => send(early.ids));
    }
  }, [client, readMissedCanvas]);

  const scheduleCanvas = useCallback((next: Board) => {
    if (!client.online) return;
    canvasLatestRef.current = { ink: next.ink, frames: next.frames };
    canvasDirtyRef.current = true;
    if (canvasTimerRef.current !== null) clearTimeout(canvasTimerRef.current);
    canvasTimerRef.current = setTimeout(() => flushCanvas(false), CANVAS_SYNC_MS);
  }, [client, flushCanvas]);

  /** Registers a note save so a submit can wait for it; the entry clears itself unless a newer save replaced it. */
  const trackSave = useCallback((id: string, save: Promise<void>): Promise<void> => {
    const saves = notePromisesRef.current;
    saves.set(id, save);
    void save.finally(() => {
      if (saves.get(id) === save) saves.delete(id);
    });
    return save;
  }, []);

  /**
   * POST a local note once it has text (or right away when `force`, e.g. a picked element), else PATCH the server mark.
   * Resolves once this note is fully saved, including the canvas PUT it waits for and any follow-up PATCH.
   */
  const persistNote = useCallback((id: string, force = false, keepalive = false): Promise<void> => {
    const present = historyRef.current.present;
    const shown = present.marks.find((m) => m.id === id);
    const found = shown && shown.status !== "resolved" ? shown : failedCreatesRef.current.get(id);
    if (!client.online || !found?.note) return Promise.resolve();
    if (!keepalive && pinsToCanvas(found) && (canvasDirtyRef.current || canvasInflightRef.current > 0)) {
      flushCanvas(false);
      return trackSave(id, canvasChainRef.current.then(() => {
        if (canvasFailedRef.current) {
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
      // Discarded or resolved while its POST was in flight: the server copy must not come back open on the next refresh.
      if (!before || before.status === "resolved") void client.resolveMark(saved.id);
      if (!before) return undefined;
      setHistory(mapVersioned(historyRef.current, (b) => adoptServerMark(b, id, new Set(), saved)));
      if (draftRef.current) setDraft(adoptServerMark(draftRef.current, id, new Set(), saved));
      // The open edit keeps its draft under the new id, so no server snapshot replaces what the human is typing.
      if (lateDraft !== undefined) noteDraftsRef.current.set(saved.id, lateDraft);
      // The server may have kept the text of the failed try.
      const stale = retried || before.note !== found.note || (lateDraft !== undefined && lateDraft !== draft);
      return stale ? persistNoteRef.current(saved.id) : undefined;
    });
    return trackSave(id, create);
  }, [client, flushCanvas, setDraft, setHistory, trackSave]);
  const persistNoteRef = useRef(persistNote);
  persistNoteRef.current = persistNote;

  /** Debounced note sync; `text` is the live (uncommitted) textarea value while the human types. */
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

  /** An edit on `id` ended: its live draft goes, and the note as committed is what the server gets. */
  const endNoteEdit = useCallback((id: string) => {
    if (noteDraftsRef.current.delete(id)) syncNote(id);
  }, [syncNote]);

  /** Notes whose local copy is newer than anything the server can send: debounced, drafted, or mid-save. */
  const pendingNoteIds = useCallback(
    (): ReadonlySet<string> => new Set([...failedNotesRef.current, ...noteTimersRef.current.keys(), ...noteDraftsRef.current.keys(), ...notePromisesRef.current.keys()]),
    [],
  );

  /** Changed sticky notes (text, tone, position, re-anchoring) PATCH after a short debounce. */
  const syncChangedNotes = useCallback((prev: Board, next: Board) => {
    if (prev.marks === next.marks) return;
    const before = new Map(prev.marks.map((m) => [m.id, m.note]));
    for (const m of next.marks) {
      const was = before.get(m.id);
      if (!m.note || !before.has(m.id) || was === m.note) continue;
      // A committed text change supersedes the live draft; a tone, size or position change keeps what is being typed.
      if (was?.text !== m.note.text) noteDraftsRef.current.delete(m.id);
      syncNote(m.id);
    }
  }, [syncNote]);

  /**
   * Card frames and stack ranks PATCH immediately; human ink and frames save as one debounced canvas PUT;
   * changed sticky notes, and notes whose object moved or resized, PATCH after a short debounce.
   */
  const syncFrames = useCallback((prev: Board, next: Board) => {
    for (const { card, zIndex, geomChanged } of changedFrames(prev, next)) {
      if (!card.id.startsWith(PENDING_CARD_PREFIX)) void client.patchFrame(card, zIndex, geomChanged);
    }
    if (prev.ink !== next.ink || prev.frames !== next.frames) scheduleCanvas(next);
    syncChangedNotes(prev, next);
    for (const id of movedTargetNotes(prev, next)) if (!isLocalId(id)) syncNote(id);
  }, [client, scheduleCanvas, syncChangedNotes, syncNote]);

  /**
   * Every commit re-glues bound arrow endpoints to their targets, so moves, resizes, deletes and undo all keep arrows
   * attached, and frees notes whose object it deleted at their current spot.
   */
  const commitBoard = useCallback((next: Board) => {
    const h = historyRef.current;
    const n = commitVersioned(h, resolveBindingsFrom(h.present, detachOrphanNotes(h.present, next)));
    if (n === h) return;
    setHistory(n);
    syncFrames(h.present, n.present);
  }, [setHistory, syncFrames]);

  /** Upgrades a shape's resolved DOM section anchor in place without adding a second undo step. */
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

  /** Swaps in browser-fitted agent section boxes (and re-glues arrows bound to them) without an undo step. */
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
    // Edge edits commit their own PATCH; undo / redo re-sends the inbound edges of every target card it touched.
    for (const [to, edges] of changedIncomingEdges(h.present, n.present)) void client.patchIncomingEdges(to, edges);
  }, [client, setHistory, syncFrames]);

  /** Cards deleted moments ago: off every snapshot and hidden from server merges until the undo window closes. */
  const stashRef = useRef<CardStash | null>(null);

  /** Layout-dependent changes need each snapshot's position before applying the update. */
  const applyRemoteAll = useCallback((fn: (b: Board) => Board) => {
    const stash = stashRef.current;
    const settle = (b: Board): Board => resolveBindingsFrom(b, detachOrphanNotes(b, hideStash(fn(b), stash)));
    setHistory(rebaseVersioned(historyRef.current, settle, reconcileBoard, EMPTY_REMOTE_REBASE));
    if (draftRef.current) setDraft(settle(draftRef.current));
  }, [setDraft, setHistory]);

  /** Record remote changes once and reconcile dormant snapshots when undo or redo activates them. */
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

  /** Debounced auto-fit PATCHes: the newest height each card still owes the server, and its pending timer. */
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

  /**
   * A live content height for an `auto` card: the card resizes in every history snapshot (never its own ⌘Z
   * step), bound arrows re-glue through `applyRemote`, and the settled height PATCHes after `AUTOFIT_SYNC_MS`.
   */
  const applyAutoFitHeight = useCallback((id: string, measuredH: number) => {
    const layout = draftRef.current ?? historyRef.current.present;
    const card = layout.cards.find((c) => c.id === id);
    if (!card) return;
    // A delete can be undone for a few seconds. Reserve those cards' places until it settles.
    const stash = stashRef.current;
    const fit = (c: Card, b: Board) => autoFitTarget(c, measuredH, stash ? { ...b, cards: [...b.cards, ...stash.cards] } : b);
    const h = fit(card, layout);
    if (h !== autoFitTarget(card, measuredH)) {
      blockedFitsRef.current.set(id, { rev: card.rev, width: card.frame.w, measuredH });
    } else blockedFitsRef.current.delete(id);
    if (h === null) return;
    const inkBefore = historyRef.current.present.ink;
    // Undoing a move can put the obstacle back. Fit each snapshot against its own layout.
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
    // Arrows bound to the card's ports re-glued to its new edge; persist them like any other canvas edit.
    const present = historyRef.current.present;
    if (present.ink !== inkBefore) scheduleCanvas(present);
    autoFitOwedRef.current.set(id, h);
    const timers = autoFitTimersRef.current;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => sendAutoFit(id, false), AUTOFIT_SYNC_MS));
  }, [applyRemoteAll, scheduleCanvas, sendAutoFit]);

  // A neighbor moving away doesn't resize the content, so no fresh measurement will arrive.
  const retryBlockedFits = useCallback(() => {
    for (const [id, fit] of blockedFitsRef.current) {
      const card = historyRef.current.present.cards.find((c) => c.id === id);
      if (!card || card.rev !== fit.rev || card.frame.w !== fit.width || !isAutoHeight(card)) {
        blockedFitsRef.current.delete(id);
      } else if (!draggingRef.current.has(id)) applyAutoFitHeight(id, fit.measuredH);
    }
  }, [applyAutoFitHeight]);
  useEffect(retryBlockedFits, [history.present.cards, history.present.frames, history.present.ink, history.present.primitives, retryBlockedFits]);

  /**
   * Cards leave every history snapshot (⌘Z must not resurrect what the server deleted), then
   * `DELETE /v1/cards/:id` runs for each server card; local-only placeholders never hit the network.
   */
  const deleteCards = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const before = historyRef.current.present;
    applyRemoteAll((b) => removeCards(b, ids));
    syncChangedNotes(before, historyRef.current.present);
    for (const id of ids) if (!id.startsWith(PENDING_CARD_PREFIX)) void client.deleteCard(id);
  }, [applyRemoteAll, client, syncChangedNotes]);

  /** Sends the held `DELETE /v1/cards/:id` calls now; after this the delete can no longer be undone. */
  const flushCardDeletes = useCallback(() => {
    const stash = stashRef.current;
    if (!stash) return;
    stashRef.current = null;
    for (const id of stash.ids) if (!id.startsWith(PENDING_CARD_PREFIX)) void client.deleteCard(id);
    retryBlockedFits();
  }, [client, retryBlockedFits]);

  /**
   * Undoable card delete: the cards (as they stood on `from`) leave every snapshot at once, and the server only
   * hears about it on `flushCardDeletes` (the Undo toast timing out, a second delete, or leaving the board).
   */
  const deleteCardsLater = useCallback((from: Board, ids: ReadonlySet<string>) => {
    flushCardDeletes();
    const stash = stashCards(from, ids);
    if (!stash) return;
    stashRef.current = stash;
    const before = historyRef.current.present;
    applyRemoteAll((b) => b);
    // Notes on the deleted cards are now free-floating; tell the server so an undo or reload agrees.
    syncChangedNotes(before, historyRef.current.present);
  }, [applyRemoteAll, flushCardDeletes, syncChangedNotes]);

  /** Puts the just-deleted cards, their edges and arrow bindings back with no server delete; false when nothing is pending. */
  const restoreCards = useCallback((): boolean => {
    const stash = stashRef.current;
    if (!stash) return false;
    stashRef.current = null;
    applyRemoteAll((b) => restoreStash(b, stash));
    if (stash.bindings.size > 0) scheduleCanvas(historyRef.current.present);
    // Someone else may have revised or deleted these cards while they were hidden.
    void refreshRemoteRef.current();
    return true;
  }, [applyRemoteAll, scheduleCanvas]);

  /** Outside undo history: optimistic placeholders that the server's card replaces. */
  const addTransientCard = useCallback((card: Card) => {
    applyRemoteLive((b) => (b.cards.some((c) => c.id === card.id) ? b : { ...b, cards: [...b.cards, card] }));
  }, [applyRemoteLive]);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const result = await client.loadBoard(signal);
    if (signal?.aborted) return result;
    // The demo Board only stands in for one that never loaded.
    if (!result.live && historyRef.current.present !== EMPTY) return result;
    setHistory(createVersionedHistory(resolveBindings(result.board), EMPTY_REMOTE_REBASE));
    syncedCanvasRef.current = result.board;
    if (result.palette) setPaletteState(result.palette);
    setReadonly(result.readonly);
    notifyReady();
    return result;
  }, [client, setHistory]);

  const glow = useCallback((id: string) => {
    const timers = glowTimersRef.current;
    clearTimeout(timers.get(id));
    setAgentWrites((was) => (was.has(id) ? was : new Set([...was, id])));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        setAgentWrites((was) => new Set([...was].filter((k) => k !== id)));
      }, AGENT_WRITE_GLOW_MS),
    );
  }, []);

  /** Cards whose recent agent write arrived before `refreshRemote` landed, so the glow starts fresh once visible. */
  const pendingGlowRef = useRef(new Set<string>());
  const refreshInflightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const lastFocusRefreshRef = useRef(0);

  /**
   * Server canvas wins only when it changed elsewhere: never over an unsaved or in-flight local canvas save,
   * and never for the echo of our own save, so ⌘Z history keeps its ink. Coalesced single-flight so bursts
   * of SSE events never apply an older snapshot over a newer one.
   */
  const refreshRemote = useCallback(async () => {
    /** A card write or a newer event overtook this read, so it can hold older cards than the browser does. */
    const overtaken = (writes: number, seq: number, server: Board): boolean => {
      const latestSeq = historyRef.current.present.seq;
      return client.cardWriteCount !== writes || (latestSeq !== seq && server.seq < latestSeq);
    };
    /** The local canvas wins while a save raced this read (until `readMissedCanvas`) or when the server's matches it. */
    const keepLocalCanvas = (canvasSaves: number, server: Board): boolean => {
      if (canvasBusy() || canvasSavesRef.current !== canvasSaves) canvasMissedRef.current = true;
      return canvasMissedRef.current || sameCanvas(server, syncedCanvasRef.current);
    };
    /** Merges a fresh read into the present (and any draft), rebasing all of undo history when ids vanished. */
    const applyServerBoard = (server: Board, keepCanvas: boolean): void => {
      const synced = syncedCanvasRef.current;
      const h = historyRef.current;
      const dragging = draggingRef.current;
      const pendingNotes = pendingNoteIds();
      const stash = stashRef.current;
      const merged = hideStash(
        mergeServerBoard(h.present, server, dragging, keepCanvas ? "local" : "server", pendingNotes),
        stash,
      );
      if (!keepCanvas) syncedCanvasRef.current = server;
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
    /** Restarts the glow of agent writes that arrived before this read, now that it shows them. */
    const glowPending = (): void => {
      if (pendingGlowRef.current.size === 0) return;
      const ids = [...pendingGlowRef.current];
      pendingGlowRef.current.clear();
      for (const id of ids) glow(id);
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
        const canvasSaves = canvasSavesRef.current;
        const { seq } = historyRef.current.present;
        const result = await client.loadBoard();
        if (!result.live) continue;
        if (overtaken(writes, seq, result.board)) {
          refreshQueuedRef.current = true;
          continue;
        }
        applyServerBoard(result.board, keepLocalCanvas(canvasSaves, result.board));
        readMissedCanvas();
        if (result.palette) {
          setPaletteState(result.palette);
          paletteChangeRef.current?.(result.palette);
        }
        glowPending();
      } while (refreshQueuedRef.current);
    } finally {
      refreshInflightRef.current = false;
    }
  }, [applyRemoteAll, canvasBusy, client, glow, pendingNoteIds, readMissedCanvas, setDraft, setHistory]);

  useEffect(() => {
    const timers = glowTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const onEvent = useCallback((ev: DeskEvent) => {
    if (CARD_EVENTS.has(ev.type) && isAgentEvent(ev)) {
      const id = ev.data.cardId ?? ev.data.id;
      if (typeof id === "string" && id !== "") {
        glow(id);
        pendingGlowRef.current.add(id);
      }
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
      const next = ev.data.palette as Palette;
      setPaletteState(next);
      paletteChangeRef.current?.(next);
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
  }, [applyRemoteLive, glow, pendingNoteIds, refreshRemote]);

  const onReconnect = useCallback(() => {
    // A note whose create failed while the link was down is still local; creates are never replayed, so send it now.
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

  useEffect(() => {
    if (workspacePalette) setPaletteState(workspacePalette);
  }, [workspacePalette]);

  useEffect(() => {
    applyPalette(palette);
    postPalette(palette);
    try {
      localStorage.setItem(PALETTE_KEY, palette);
    } catch {
      /* private mode: palette just won't persist */
    }
  }, [palette]);

  const choosePalette = useCallback((p: Palette) => {
    setPaletteState(p);
    paletteChangeRef.current?.(p);
    void client.setPalette(p);
  }, [client]);

  /** Sends every debounced edit now (canvas PUT, sticky-note POST / PATCH, auto-fit) so a reload drops nothing. */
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

  /**
   * Sends every queued note edit and every unsaved local note, then waits until no note save is queued or in flight.
   * A save can queue another (canvas PUT, then the note's POST, then a PATCH for text typed meanwhile), hence the rounds.
   */
  const settleNotes = useCallback(async (requested?: readonly string[]): Promise<boolean> => {
    const targeted = (mark: Mark) => !requested || requested.includes(mark.id) || (mark.clientKey !== undefined && requested.includes(mark.clientKey));
    const unsaved = (mark: Mark) => mark.status === "open" && targeted(mark) && failedNotesRef.current.has(mark.id);
    // Retry failed writes once per explicit Send or Restore. Keep rejected text visible for another attempt.
    if (canvasFailedRef.current) canvasDirtyRef.current = true;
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
      await Promise.all([canvasChainRef.current, ...notePromisesRef.current.values()]);
      if (noteTimersRef.current.size === 0 && notePromisesRef.current.size === 0 && !canvasDirtyRef.current) {
        return !canvasFailedRef.current && !historyRef.current.present.marks.some(unsaved);
      }
    }
    return false;
  }, []);

  const restoreSnapshot = useCallback(async (sha: string) => {
    flushDeletesRef.current();
    if (!(await settleNotes())) return null;
    const restored = await client.restoreBoard(sha);
    if (restored) await reload();
    return restored;
  }, [client, reload, settleNotes]);

  /** Text of each note as this browser last sent it, so a note edited after sending can say so. */
  const [sentTexts, setSentTexts] = useState<ReadonlyMap<string, string>>(() => loadSentTexts(boardId));
  const sentTextsRef = useRef(sentTexts);
  sentTextsRef.current = sentTexts;

  /**
   * Waits for every note save, posts one `POST /v1/feedback/submit` batch, and stamps `submittedAt` locally. A
   * per-note send whose notes are all unsaved sends nothing (`count: 0`) rather than the whole board.
   */
  const submitFeedback = useCallback(
    async (req: SubmitFeedbackRequest = {}) => {
      if (!client.online) return null;
      if (!(await settleNotes(req.markIds))) return null;
      const { marks, seq } = historyRef.current.present;
      const scope = submitScope(req.markIds, marks);
      if (scope.kind === "none") return { seq, submittedAt: "", markIds: [], count: 0 };
      // Edits made while the request is in flight still belong to the next review.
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

  /** Links ink to the mark that carries it to the agent, outside undo history; resolving the mark then hides the ink. */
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
    /** Public-read visitors and read-only embeds: no edit chrome, and the client drops every write. */
    readonly,
    /** Bumps on every `trace.updated` event so an open Timeline refetches. */
    traceRev,
    agentWrites,
    syncNote,
    endNoteEdit,
    /** POST a local note immediately, even before it has text. */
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
    /** Merge the server board in place; SSE never echoes this browser's own writes back to it. */
    refresh: refreshRemote,
  };
}
