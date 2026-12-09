import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyEvent,
  canvasKey,
  changedEdgeTargets,
  DeskClient,
  focusTargetOf,
  isAgentEvent,
  mergeServerBoard,
  removeCards,
  type DeskEvent,
  type FocusTarget,
} from "./engine/boardSync";
import { AGENT_WRITE_GLOW_MS } from "./engine/agentWorking";
import { hideStash, restoreStash, stashCards, type CardStash } from "./engine/cardStash";
import { canRedo, canUndo, changedFrames, commit, createHistory, rebase, redo, undo, type History } from "./engine/interaction";
import { AUTOFIT_SYNC_MS, autoFitTarget, isAutoHeight } from "./engine/sizing";
import { detachOrphanNotes, markRef, movedTargetNotes, targetLookup } from "./engine/notes";
import { resolveBindings } from "./engine/snap";
import { boardActivityOf, type BoardActivity } from "./engine/workspace";
import { activeHost, applyPalette, notifyReady, type LiveTransport } from "./host";
import { postPalette } from "./primitives/ArtifactCard";
import { PALETTES, type Board, type Card, type ConnectionStatus, type InkShape, type Mark, type Palette, type SectionAnchor } from "./types";

const EMPTY: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };
const PALETTE_KEY = "desk.palette";
/** Quiet period before a sticky-note edit (typing, drag, tone) is sent as `PATCH /v1/marks/:id`. */
const NOTE_SYNC_MS = 350;
/** Quiet period before human ink / frame edits are sent as one `PUT /v1/board/canvas`. */
const CANVAS_SYNC_MS = 200;
/** Browsers cap the summed body of in-flight `keepalive` requests at 64 KiB; bigger saves use a plain fetch. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;
const PENDING_CARD_PREFIX = "x-pending-";
/** SSE card writes that light up the card's agent-working overlay for a moment. */
const AGENT_WRITE_EVENTS: ReadonlySet<string> = new Set(["card.created", "card.updated", "card.written", "card.reverted"]);
/** Minimum interval between focus/visibility catch-up refreshes. */
const FOCUS_REFRESH_MS = 1000;
/** How long a deleted card can be brought back before its `DELETE /v1/cards/:id` goes out. */
export const CARD_UNDO_MS = 5000;

const canvasBody = (b: Pick<Board, "ink" | "frames">): string => JSON.stringify({ ink: b.ink, frames: b.frames });
const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Notes pinned to human ink or frames wait for the canvas save, so the server can find their object. */
const pinsToCanvas = (mark: Mark): boolean => {
  const kind = markRef(mark)?.kind;
  return kind === "shape" || kind === "frame";
};
const isLocalId = (id: string): boolean => id.startsWith("local-");

function storedPalette(): Palette {
  try {
    const v = localStorage.getItem(PALETTE_KEY);
    return PALETTES.includes(v as Palette) ? (v as Palette) : "night";
  } catch {
    return "night";
  }
}

/** Replace a locally-created mark with the server's record (new id/label), re-pointing its ink. */
function adoptServerMark(board: Board, localId: string | null, shapeIds: ReadonlySet<string>, mark: Mark): Board {
  const known = board.marks.some((m) => m.id === mark.id);
  const localMark = localId ? board.marks.find((m) => m.id === localId) : undefined;
  // The local note is fresher than the server echo (the human may still be typing), and keeps its React key.
  const marks = known
    ? board.marks
        .filter((m) => m.id !== localId)
        .map((m) =>
          m.id === mark.id && localMark
            ? { ...m, note: localMark.note ?? m.note, clientKey: localMark.clientKey ?? localMark.id }
            : m,
        )
    : localId
      ? board.marks.map((m) => (m.id === localId ? { ...mark, note: m.note ?? mark.note, clientKey: m.clientKey ?? m.id } : m))
      : [...board.marks, mark];
  const ink = board.ink.map((s) => (shapeIds.has(s.id) || (localId && s.markId === localId) ? { ...s, markId: mark.id } : s));
  return { ...board, marks, ink };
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
  liveTransport: LiveTransport = activeHost().liveTransport ?? "sse",
) {
  const client = useMemo(() => {
    const next = new DeskClient(undefined, boardId);
    next.readonly = activeHost().readonly === true;
    return next;
  }, [boardId]);
  const [readonly, setReadonly] = useState(() => activeHost().readonly === true);
  const [history, setHistoryState] = useState<History<Board>>(() => createHistory(EMPTY));
  const historyRef = useRef(history);
  const [draft, setDraftState] = useState<Board | null>(null);
  const draftRef = useRef<Board | null>(null);
  const [palette, setPaletteState] = useState<Palette>(() => workspacePalette ?? storedPalette());
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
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

  const setHistory = useCallback((next: History<Board>) => {
    historyRef.current = next;
    setHistoryState(next);
  }, []);
  const setDraft = useCallback((next: Board | null) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const noteDraftsRef = useRef(new Map<string, string>());
  const noteTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const creatingRef = useRef(new Set<string>());
  const notePromisesRef = useRef(new Map<string, Promise<void>>());
  const localToServerIdRef = useRef(new Map<string, string>());

  /** Human canvas save state: the newest ink/frames, whether they still need a PUT, and how many PUTs are in flight. */
  const canvasLatestRef = useRef<Pick<Board, "ink" | "frames">>(EMPTY);
  const canvasDirtyRef = useRef(false);
  const canvasInflightRef = useRef(0);
  const canvasTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasChainRef = useRef<Promise<void>>(Promise.resolve());
  /** `canvasKey` of the canvas the server holds as far as this browser knows (loaded or last saved). */
  const syncedCanvasRef = useRef("");

  /** Sends the newest canvas now; normal saves queue behind the previous PUT, a `keepalive` save (page hide) goes at once. */
  const flushCanvas = useCallback((keepalive: boolean) => {
    if (canvasTimerRef.current !== null) clearTimeout(canvasTimerRef.current);
    canvasTimerRef.current = null;
    if (!canvasDirtyRef.current) return;
    canvasDirtyRef.current = false;
    canvasInflightRef.current += 1;
    const send = async (): Promise<void> => {
      const latest = canvasLatestRef.current;
      const body = canvasBody(latest);
      const ok = await client.saveCanvas(body, keepalive && byteLength(body) < KEEPALIVE_MAX_BYTES);
      canvasInflightRef.current -= 1;
      if (ok) syncedCanvasRef.current = canvasKey(latest);
    };
    canvasChainRef.current = keepalive ? send() : canvasChainRef.current.then(send);
  }, [client]);

  const scheduleCanvas = useCallback((next: Board) => {
    if (!client.online) return;
    canvasLatestRef.current = { ink: next.ink, frames: next.frames };
    canvasDirtyRef.current = true;
    if (canvasTimerRef.current !== null) clearTimeout(canvasTimerRef.current);
    canvasTimerRef.current = setTimeout(() => flushCanvas(false), CANVAS_SYNC_MS);
  }, [client, flushCanvas]);

  /** POST a local note once it has text (or right away when `force`, e.g. a picked element), else PATCH the server mark. */
  const persistNote = useCallback((id: string, force = false, keepalive = false) => {
    const present = historyRef.current.present;
    const found = present.marks.find((m) => m.id === id);
    if (!client.online || !found?.note || found.status === "resolved") return;
    if (!keepalive && pinsToCanvas(found) && (canvasDirtyRef.current || canvasInflightRef.current > 0)) {
      flushCanvas(false);
      void canvasChainRef.current.then(() => persistNoteRef.current(id, force));
      return;
    }
    const draft = noteDraftsRef.current.get(id);
    const mark: Mark = draft === undefined ? found : { ...found, note: { ...found.note, text: draft } };
    const ref = markRef(mark);
    const frame = ref ? targetLookup(present)(ref) : null;
    if (!isLocalId(id)) {
      const save = client.updateNote(mark, frame, keepalive).then(() => undefined);
      notePromisesRef.current.set(id, save);
      void save.finally(() => {
        if (notePromisesRef.current.get(id) === save) notePromisesRef.current.delete(id);
      });
      return;
    }
    if ((!force && !mark.note?.text.trim()) || creatingRef.current.has(id)) return;
    creatingRef.current.add(id);
    const create = client.postNote(mark, frame, keepalive).then((saved) => {
      creatingRef.current.delete(id);
      if (!saved) return;
      localToServerIdRef.current.set(id, saved.id);
      const before = historyRef.current.present.marks.find((m) => m.id === id);
      const lateDraft = noteDraftsRef.current.get(id);
      noteDraftsRef.current.delete(id);
      setHistory(rebase(historyRef.current, (b) => adoptServerMark(b, id, new Set(), saved)));
      if (draftRef.current) setDraft(adoptServerMark(draftRef.current, id, new Set(), saved));
      // Edits made while the POST was in flight land as one PATCH on the new id.
      if (lateDraft !== undefined && lateDraft !== draft) noteDraftsRef.current.set(saved.id, lateDraft);
      if (before?.note !== found.note || (lateDraft !== undefined && lateDraft !== draft)) persistNoteRef.current(saved.id);
    });
    notePromisesRef.current.set(id, create);
    void create.finally(() => {
      if (notePromisesRef.current.get(id) === create) notePromisesRef.current.delete(id);
    });
  }, [client, flushCanvas, setDraft, setHistory]);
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
        persistNoteRef.current(id);
      }, NOTE_SYNC_MS),
    );
  }, []);

  /** Changed sticky notes (text, tone, position, re-anchoring) PATCH after a short debounce. */
  const syncChangedNotes = useCallback((prev: Board, next: Board) => {
    if (prev.marks === next.marks) return;
    const before = new Map(prev.marks.map((m) => [m.id, m.note]));
    for (const m of next.marks) {
      if (!m.note || !before.has(m.id) || before.get(m.id) === m.note) continue;
      noteDraftsRef.current.delete(m.id);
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
    const n = commit(h, resolveBindings(detachOrphanNotes(h.present, next)));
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
      setHistory({ ...h, present: nextPresent });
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
      const nextPresent = resolveBindings({ ...h.present, ink: h.present.ink.map((s) => byId.get(s.id) ?? s) });
      setHistory({ ...h, present: nextPresent });
      scheduleCanvas(nextPresent);
    },
    [scheduleCanvas, setHistory],
  );

  const step = useCallback((dir: "undo" | "redo") => {
    const h = historyRef.current;
    const n = dir === "undo" ? undo(h) : redo(h);
    if (n === h) return;
    setHistory(n);
    syncFrames(h.present, n.present);
    // Edge edits commit their own PATCH; undo / redo re-sends the inbound edges of every target card it touched.
    for (const to of changedEdgeTargets(h.present, n.present)) void client.patchIncomingEdges(to, n.present.edges);
  }, [client, setHistory, syncFrames]);

  /** Cards deleted moments ago: off every snapshot and hidden from server merges until the undo window closes. */
  const stashRef = useRef<{ readonly stash: CardStash; readonly timer: ReturnType<typeof setTimeout> } | null>(null);

  const applyRemote = useCallback((fn: (b: Board) => Board) => {
    const settle = (b: Board): Board => resolveBindings(detachOrphanNotes(b, hideStash(fn(b), stashRef.current?.stash ?? null)));
    setHistory(rebase(historyRef.current, settle));
    if (draftRef.current) setDraft(settle(draftRef.current));
  }, [setDraft, setHistory]);

  /** Debounced auto-fit PATCHes: the newest height each card still owes the server, and its pending timer. */
  const autoFitOwedRef = useRef(new Map<string, number>());
  const autoFitTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const sendAutoFit = useCallback((id: string, keepalive: boolean) => {
    const timers = autoFitTimersRef.current;
    clearTimeout(timers.get(id));
    timers.delete(id);
    const h = autoFitOwedRef.current.get(id);
    autoFitOwedRef.current.delete(id);
    if (h !== undefined && client.online && !id.startsWith(PENDING_CARD_PREFIX)) void client.patchAutoFitHeight(id, h, keepalive);
  }, [client]);

  /**
   * A live content height for an `auto` card: the card resizes in every history snapshot (never its own ⌘Z
   * step), bound arrows re-glue through `applyRemote`, and the settled height PATCHes after `AUTOFIT_SYNC_MS`.
   */
  const applyAutoFitHeight = useCallback((id: string, measuredH: number) => {
    const card = (draftRef.current ?? historyRef.current.present).cards.find((c) => c.id === id);
    const h = card ? autoFitTarget(card, measuredH) : null;
    if (h === null) return;
    const inkBefore = historyRef.current.present.ink;
    applyRemote((b) => ({ ...b, cards: b.cards.map((c) => (c.id === id && isAutoHeight(c) ? { ...c, frame: { ...c.frame, h } } : c)) }));
    // Arrows bound to the card's ports re-glued to its new edge; persist them like any other canvas edit.
    const present = historyRef.current.present;
    if (present.ink !== inkBefore) scheduleCanvas(present);
    autoFitOwedRef.current.set(id, h);
    const timers = autoFitTimersRef.current;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => sendAutoFit(id, false), AUTOFIT_SYNC_MS));
  }, [applyRemote, scheduleCanvas, sendAutoFit]);

  /**
   * Cards leave every history snapshot (⌘Z must not resurrect what the server deleted), then
   * `DELETE /v1/cards/:id` runs for each server card; local-only placeholders never hit the network.
   */
  const deleteCards = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const before = historyRef.current.present;
    applyRemote((b) => removeCards(b, ids));
    syncChangedNotes(before, historyRef.current.present);
    for (const id of ids) if (!id.startsWith(PENDING_CARD_PREFIX)) void client.deleteCard(id);
  }, [applyRemote, client, syncChangedNotes]);

  /** Sends the held `DELETE /v1/cards/:id` calls now; after this the delete can no longer be undone. */
  const flushCardDeletes = useCallback(() => {
    const held = stashRef.current;
    if (!held) return;
    clearTimeout(held.timer);
    stashRef.current = null;
    for (const id of held.stash.ids) if (!id.startsWith(PENDING_CARD_PREFIX)) void client.deleteCard(id);
  }, [client]);

  /**
   * Undoable card delete: the cards (as they stood on `from`) leave every snapshot at once, and the server
   * only hears about it after `CARD_UNDO_MS`. A second delete settles the first.
   */
  const deleteCardsLater = useCallback((from: Board, ids: ReadonlySet<string>) => {
    flushCardDeletes();
    const stash = stashCards(from, ids);
    if (!stash) return;
    stashRef.current = { stash, timer: setTimeout(flushCardDeletes, CARD_UNDO_MS) };
    const before = historyRef.current.present;
    applyRemote((b) => b);
    // Notes on the deleted cards are now free-floating; tell the server so an undo or reload agrees.
    syncChangedNotes(before, historyRef.current.present);
  }, [applyRemote, flushCardDeletes, syncChangedNotes]);

  /** Puts the just-deleted cards, their edges and arrow bindings back with no server delete; false when nothing is pending. */
  const restoreCards = useCallback((): boolean => {
    const held = stashRef.current;
    if (!held) return false;
    clearTimeout(held.timer);
    stashRef.current = null;
    applyRemote((b) => restoreStash(b, held.stash));
    if (held.stash.bindings.size > 0) scheduleCanvas(historyRef.current.present);
    return true;
  }, [applyRemote, scheduleCanvas]);

  /** Outside undo history: optimistic placeholders that the server's card replaces. */
  const addTransientCard = useCallback((card: Card) => {
    applyRemote((b) => (b.cards.some((c) => c.id === card.id) ? b : { ...b, cards: [...b.cards, card] }));
  }, [applyRemote]);

  const reload = useCallback(async () => {
    const result = await client.loadBoard();
    setHistory(createHistory(resolveBindings(result.board)));
    syncedCanvasRef.current = canvasKey(result.board);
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
    if (refreshInflightRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshInflightRef.current = true;
    try {
      do {
        refreshQueuedRef.current = false;
        const result = await client.loadBoard();
        if (!result.live) continue;
        const key = canvasKey(result.board);
        const busy = canvasDirtyRef.current || canvasInflightRef.current > 0;
        const canvas = busy || key === syncedCanvasRef.current ? "local" : "server";
        if (canvas === "server") syncedCanvasRef.current = key;
        const pendingNotes = new Set([...noteTimersRef.current.keys(), ...noteDraftsRef.current.keys()]);
        applyRemote((b) => mergeServerBoard(b, result.board, draggingRef.current, canvas, pendingNotes));
        if (result.palette) {
          setPaletteState(result.palette);
          paletteChangeRef.current?.(result.palette);
        }
        if (pendingGlowRef.current.size > 0) {
          const ids = [...pendingGlowRef.current];
          pendingGlowRef.current.clear();
          for (const id of ids) glow(id);
        }
      } while (refreshQueuedRef.current);
    } finally {
      refreshInflightRef.current = false;
    }
  }, [applyRemote, client, glow]);

  useEffect(() => {
    const timers = glowTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const onEvent = useCallback((ev: DeskEvent) => {
    if (AGENT_WRITE_EVENTS.has(ev.type) && isAgentEvent(ev)) {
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
    if (applyEvent(historyRef.current.present, ev, draggingRef.current) === null) {
      void refreshRemote();
      return;
    }
    applyRemote((b) => applyEvent(b, ev, draggingRef.current) ?? b);
  }, [applyRemote, glow, refreshRemote]);

  const onReconnect = useCallback(() => {
    void refreshRemote();
    workspaceRef.current?.(null);
  }, [refreshRemote]);

  useEffect(() => {
    let alive = true;
    let stop = (): void => undefined;
    void reload().then(({ board }) => {
      if (!alive) return;
      loadedRef.current(board);
      stop = client.subscribe(board.seq, onEvent, setStatus, onReconnect, liveTransport);
    });
    return () => {
      alive = false;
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
    try {
      localStorage.setItem(PALETTE_KEY, p);
    } catch {
      /* private mode: palette just won't persist */
    }
    void client.setPalette(p);
  }, [client]);

  /** Sends every debounced edit now (canvas PUT, sticky-note POST / PATCH, auto-fit) so a reload drops nothing. */
  const flushPending = useCallback((keepalive: boolean) => {
    flushCanvas(keepalive);
    const timers = noteTimersRef.current;
    for (const [id, timer] of timers) {
      clearTimeout(timer);
      timers.delete(id);
      persistNoteRef.current(id, false, keepalive);
    }
    for (const id of [...autoFitOwedRef.current.keys()]) sendAutoFit(id, keepalive);
  }, [flushCanvas, sendAutoFit]);
  const flushRef = useRef(flushPending);
  flushRef.current = flushPending;

  const flushDeletesRef = useRef(flushCardDeletes);
  flushDeletesRef.current = flushCardDeletes;

  /** Sends every pending edit first, restores `sha` on the server, then swaps in the restored board (fresh ⌘Z history). */
  const restoreSnapshot = useCallback(async (sha: string) => {
    flushRef.current(false);
    flushDeletesRef.current();
    await canvasChainRef.current;
    const restored = await client.restoreBoard(sha);
    if (restored) await reload();
    return restored;
  }, [client, reload]);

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
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flushRef.current(true);
      else if (document.visibilityState === "visible") catchUp();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("focus", catchUp);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("focus", catchUp);
      document.removeEventListener("visibilitychange", onVisibility);
      onHide();
    };
  }, []);

  /** Flushes pending note saves, posts one `POST /v1/feedback/submit` batch, and stamps `submittedAt` locally. */
  const submitFeedback = useCallback(
    async (req: { readonly markIds?: readonly string[]; readonly message?: string } = {}) => {
      if (!client.online) return null;
      flushRef.current(false);
      await canvasChainRef.current;
      await Promise.all([...notePromisesRef.current.values()]);
      const resolvedIds = req.markIds?.map((id) => localToServerIdRef.current.get(id) ?? id).filter((id) => !isLocalId(id));
      const payload = {
        ...(resolvedIds !== undefined && resolvedIds.length > 0 ? { markIds: resolvedIds } : {}),
        ...(req.message !== undefined ? { message: req.message } : {}),
      };
      const result = await client.submitFeedback(payload);
      if (!result) return null;
      const submitted = new Set(result.markIds);
      const stamp = (b: Board): Board => ({
        ...b,
        seq: Math.max(b.seq, result.seq),
        marks: b.marks.map((m) => (submitted.has(m.id) ? { ...m, submittedAt: result.submittedAt } : m)),
      });
      setHistory(rebase(historyRef.current, stamp));
      if (draftRef.current) setDraft(stamp(draftRef.current));
      return result;
    },
    [client, setDraft, setHistory],
  );

  return {
    client,
    board: draft ?? history.present,
    present: () => historyRef.current.present,
    draft: () => draftRef.current,
    setDraft,
    commitBoard,
    patchShapeAnchor,
    fitShapes,
    undo: () => step("undo"),
    redo: () => step("redo"),
    canUndo: canUndo(history),
    canRedo: canRedo(history),
    draggingRef,
    palette,
    choosePalette,
    status,
    /** Public-read visitors and read-only embeds: no edit chrome, and the client drops every write. */
    readonly,
    /** Bumps on every `trace.updated` event so an open Timeline refetches. */
    traceRev,
    agentWrites,
    syncNote,
    /** POST a local note immediately, even before it has text. */
    persistNoteNow: (id: string) => persistNoteRef.current(id, true),
    submitFeedback,
    applyAutoFitHeight,
    deleteCards,
    deleteCardsLater,
    restoreCards,
    addTransientCard,
    reload,
    restoreSnapshot,
    /** Merge the server board in place; SSE never echoes this browser's own writes back to it. */
    refresh: refreshRemote,
  };
}
