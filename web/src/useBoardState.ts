import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyEvent, createInkQueue, DeskClient, mergeServerBoard, type DeskEvent } from "./engine/boardSync";
import { canRedo, canUndo, changedFrames, commit, createHistory, rebase, redo, undo, type History } from "./engine/interaction";
import { postPalette } from "./primitives/ArtifactCard";
import { PALETTES, type Board, type ConnectionStatus, type InkShape, type Mark, type Palette } from "./types";

const EMPTY: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };
const PALETTE_KEY = "desk.palette";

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
  const marks = known
    ? board.marks.filter((m) => m.id !== localId)
    : localId
      ? board.marks.map((m) => (m.id === localId ? { ...mark, note: mark.note ?? m.note } : m))
      : [...board.marks, mark];
  const ink = board.ink.map((s) => (shapeIds.has(s.id) || (localId && s.markId === localId) ? { ...s, markId: mark.id } : s));
  return { ...board, marks, ink };
}

/**
 * Board state: an undoable snapshot stack plus a transient `draft` used mid-gesture.
 * Remote SSE patches are rebased into every snapshot so ⌘Z never reverts an agent's work,
 * and they skip x/y for whatever card is being dragged right now.
 */
export function useBoardState(onLoaded: (board: Board) => void) {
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

  const setHistory = useCallback((next: History<Board>) => {
    historyRef.current = next;
    setHistoryState(next);
  }, []);
  const setDraft = useCallback((next: Board | null) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const syncFrames = useCallback((prev: Board, next: Board) => {
    for (const card of changedFrames(prev, next)) void client.patchFrame(card);
  }, [client]);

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

  const publishNote = useCallback((mark: Mark) => {
    if (!mark.note || !client.online) return;
    void client.postMark({ cardId: mark.cardId, shapes: [], note: mark.note, surface: "board" }).then((saved) => {
      if (saved) applyRemote((b) => adoptServerMark(b, mark.id, new Set(), saved));
    });
  }, [applyRemote, client]);

  useEffect(() => () => inkQueue.flushNow(), [inkQueue]);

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
    publishNote,
    reload,
    /** Merge the server board in place; SSE never echoes this browser's own writes back to it. */
    refresh: refreshRemote,
  };
}
