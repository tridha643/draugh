import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyEvent, createInkQueue, DeskClient, focusTargetOf, mergeServerBoard, removeCards, type DeskEvent, type FocusTarget } from "./engine/boardSync";
import { canRedo, canUndo, changedFrames, commit, createHistory, rebase, redo, undo, type History } from "./engine/interaction";
import { postPalette } from "./primitives/ArtifactCard";
import { PALETTES, type Board, type Card, type ConnectionStatus, type Frame, type InkShape, type Mark, type Palette } from "./types";

const EMPTY: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };
const PALETTE_KEY = "desk.palette";
/** Quiet period before a sticky-note edit (typing, drag, tone) is sent as `PATCH /v1/marks/:id`. */
const NOTE_SYNC_MS = 350;

const frameOf = (board: Board, cardId: string | null): Frame | null =>
  cardId === null ? null : (board.cards.find((c) => c.id === cardId)?.frame ?? null);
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
  // The local note is fresher than the server echo (the human may still be typing), and keeps its React key.
  const marks = known
    ? board.marks.filter((m) => m.id !== localId)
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
export function useBoardState(onLoaded: (board: Board) => void, onFocus?: (target: FocusTarget) => void) {
  const client = useMemo(() => new DeskClient(), []);
  const [history, setHistoryState] = useState<History<Board>>(() => createHistory(EMPTY));
  const historyRef = useRef(history);
  const [draft, setDraftState] = useState<Board | null>(null);
  const draftRef = useRef<Board | null>(null);
  const [palette, setPaletteState] = useState<Palette>(storedPalette);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const draggingRef = useRef<ReadonlySet<string>>(new Set());
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  const focusRef = useRef(onFocus);
  focusRef.current = onFocus;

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

  /** POST a local note once it has text (or right away when `force`, e.g. a picked element), else PATCH the server mark. */
  const persistNote = useCallback((id: string, force = false) => {
    const present = historyRef.current.present;
    const found = present.marks.find((m) => m.id === id);
    if (!client.online || !found?.note || found.status === "resolved") return;
    const draft = noteDraftsRef.current.get(id);
    const mark: Mark = draft === undefined ? found : { ...found, note: { ...found.note, text: draft } };
    const frame = frameOf(present, mark.cardId);
    if (!isLocalId(id)) {
      void client.updateNote(mark, frame);
      return;
    }
    if ((!force && !mark.note?.text.trim()) || creatingRef.current.has(id)) return;
    creatingRef.current.add(id);
    void client.postNote(mark, frame).then((saved) => {
      creatingRef.current.delete(id);
      if (!saved) return;
      const before = historyRef.current.present.marks.find((m) => m.id === id);
      const lateDraft = noteDraftsRef.current.get(id);
      noteDraftsRef.current.delete(id);
      setHistory(rebase(historyRef.current, (b) => adoptServerMark(b, id, new Set(), saved)));
      if (draftRef.current) setDraft(adoptServerMark(draftRef.current, id, new Set(), saved));
      // Edits made while the POST was in flight land as one PATCH on the new id.
      if (lateDraft !== undefined && lateDraft !== draft) noteDraftsRef.current.set(saved.id, lateDraft);
      if (before?.note !== found.note || (lateDraft !== undefined && lateDraft !== draft)) persistNoteRef.current(saved.id);
    });
  }, [client, setDraft, setHistory]);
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

  /** Card frames PATCH immediately; changed sticky notes (text, tone, position) PATCH after a short debounce. */
  const syncFrames = useCallback((prev: Board, next: Board) => {
    for (const card of changedFrames(prev, next)) void client.patchFrame(card);
    if (prev.marks === next.marks) return;
    const before = new Map(prev.marks.map((m) => [m.id, m.note]));
    for (const m of next.marks) {
      if (!m.note || !before.has(m.id) || before.get(m.id) === m.note) continue;
      noteDraftsRef.current.delete(m.id);
      syncNote(m.id);
    }
  }, [client, syncNote]);

  const commitBoard = useCallback((next: Board) => {
    const h = historyRef.current;
    const n = commit(h, next);
    if (n === h) return;
    setHistory(n);
    syncFrames(h.present, n.present);
  }, [setHistory, syncFrames]);

  const step = useCallback((dir: "undo" | "redo") => {
    const h = historyRef.current;
    const n = dir === "undo" ? undo(h) : redo(h);
    if (n === h) return;
    setHistory(n);
    syncFrames(h.present, n.present);
  }, [setHistory, syncFrames]);

  const applyRemote = useCallback((fn: (b: Board) => Board) => {
    setHistory(rebase(historyRef.current, fn));
    if (draftRef.current) setDraft(fn(draftRef.current));
  }, [setDraft, setHistory]);

  /**
   * Cards leave every history snapshot (⌘Z must not resurrect what the server deleted), then
   * `DELETE /v1/cards/:id` runs for each server card; local-only placeholders never hit the network.
   */
  const deleteCards = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    applyRemote((b) => removeCards(b, ids));
    for (const id of ids) if (!id.startsWith("x-pending-")) void client.deleteCard(id);
  }, [applyRemote, client]);

  /** Outside undo history: optimistic placeholders that the server's card replaces. */
  const addTransientCard = useCallback((card: Card) => {
    applyRemote((b) => (b.cards.some((c) => c.id === card.id) ? b : { ...b, cards: [...b.cards, card] }));
  }, [applyRemote]);

  const reload = useCallback(async () => {
    const result = await client.loadBoard();
    setHistory(createHistory(result.board));
    if (result.palette) setPaletteState(result.palette);
    return result;
  }, [client, setHistory]);

  const refreshRemote = useCallback(async () => {
    const result = await client.loadBoard();
    if (!result.live) return;
    applyRemote((b) => mergeServerBoard(b, result.board, draggingRef.current));
    if (result.palette) setPaletteState(result.palette);
  }, [applyRemote, client]);

  const onEvent = useCallback((ev: DeskEvent) => {
    if (ev.type === "viewport.focus") {
      const target = focusTargetOf(ev);
      if (target) focusRef.current?.(target);
      return;
    }
    if ((ev.type === "board.palette" || ev.type === "palette.changed") && PALETTES.includes(ev.data.palette as Palette)) {
      setPaletteState(ev.data.palette as Palette);
      return;
    }
    if (applyEvent(historyRef.current.present, ev, draggingRef.current) === null) {
      void refreshRemote();
      return;
    }
    applyRemote((b) => applyEvent(b, ev, draggingRef.current) ?? b);
  }, [applyRemote, refreshRemote]);

  useEffect(() => {
    let alive = true;
    let stop = (): void => undefined;
    void reload().then(({ board }) => {
      if (!alive) return;
      loadedRef.current(board);
      stop = client.subscribe(board.seq, onEvent, setStatus);
    });
    return () => {
      alive = false;
      stop();
    };
  }, [client, onEvent, reload]);

  useEffect(() => {
    document.documentElement.dataset.palette = palette;
    postPalette(palette);
    try {
      localStorage.setItem(PALETTE_KEY, palette);
    } catch {
      /* private mode: palette just won't persist */
    }
  }, [palette]);

  const choosePalette = useCallback((p: Palette) => {
    setPaletteState(p);
    void client.setPalette(p);
  }, [client]);

  const inkQueue = useMemo(
    () =>
      createInkQueue((cardId, shapes) => {
        void client.postMark({ cardId, shapes, surface: "board" }).then((mark) => {
          if (mark) applyRemote((b) => adoptServerMark(b, null, new Set(shapes.map((s) => s.id)), mark));
        });
      }),
    [applyRemote, client],
  );

  const queueInk = useCallback((shape: InkShape) => {
    if (shape.cardId && client.online) inkQueue.push(shape.cardId, shape);
  }, [client, inkQueue]);

  useEffect(() => () => inkQueue.flushNow(), [inkQueue]);
  useEffect(() => {
    const timers = noteTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  return {
    client,
    board: draft ?? history.present,
    present: () => historyRef.current.present,
    draft: () => draftRef.current,
    setDraft,
    commitBoard,
    undo: () => step("undo"),
    redo: () => step("redo"),
    canUndo: canUndo(history),
    canRedo: canRedo(history),
    draggingRef,
    palette,
    choosePalette,
    status,
    queueInk,
    syncNote,
    /** POST a local note immediately, even before it has text. */
    persistNoteNow: (id: string) => persistNoteRef.current(id, true),
    deleteCards,
    addTransientCard,
    reload,
    /** Merge the server board in place; SSE never echoes this browser's own writes back to it. */
    refresh: refreshRemote,
  };
}
