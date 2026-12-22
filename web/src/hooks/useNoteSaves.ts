import { useCallback, useRef } from "react";
import { DeskClient } from "../engine/server-sync/deskClient";
import { mapVersioned } from "../engine/boardHistory";
import { adoptServerMark, isLocalNoteId as isLocalId, markRef } from "../engine/notes";
import type { Bounds } from "../../../src/domain/geo";
import { targetLookup } from "../engine/noteTargetBounds";
import type { CanvasSaves } from "./useCanvasSaves";
import { noteView } from "../primitives/liveCardFrames";
import type { Board, Mark } from "../types";
import type { LiveBoard } from "./useVersionedBoard";

const NOTE_SYNC_MS = 350;

const pinsToCanvas = (mark: Mark): boolean => {
  const kind = markRef(mark)?.kind;
  return kind === "shape" || kind === "frame";
};

type PersistNote = (id: string, force?: boolean, keepalive?: boolean) => Promise<void>;

const withDraftText = (mark: Mark, draft: string | undefined): Mark =>
  draft === undefined || !mark.note ? mark : { ...mark, note: { ...mark.note, text: draft } };

const noteFrame = (board: Board, mark: Mark): Bounds | null => {
  const ref = markRef(mark);
  return ref ? targetLookup(board)(ref) : null;
};

const isNewerDraft = (late: string | undefined, sent: string | undefined): boolean => late !== undefined && late !== sent;

export function useNoteSaves(client: DeskClient, liveBoard: LiveBoard, canvas: CanvasSaves) {
  const { historyRef, draftRef, setHistory, setDraft } = liveBoard;
  const { flushCanvas } = canvas;
  const noteDraftsRef = useRef(new Map<string, string>());
  const noteTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const failedNotesRef = useRef(new Set<string>());
  const creatingRef = useRef(new Set<string>());
  const failedCreatesRef = useRef(new Map<string, Mark>());
  const notePromisesRef = useRef(new Map<string, Promise<void>>());

  const trackSave = useCallback((id: string, save: Promise<void>): Promise<void> => {
    const saves = notePromisesRef.current;
    saves.set(id, save);
    void save.finally(() => {
      if (saves.get(id) === save) saves.delete(id);
    });
    return save;
  }, []);

  const persistNoteRef = useRef<PersistNote>(() => Promise.resolve());
  const adoptCreatedNote = useCallback((found: Mark, sentDraft: string | undefined, saved: Mark): Promise<void> | undefined => {
    const { id } = found;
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
    const stale = retried || before.note !== found.note || isNewerDraft(lateDraft, sentDraft);
    return stale ? persistNoteRef.current(saved.id) : undefined;
  }, [client, draftRef, historyRef, setDraft, setHistory]);

  const createNote = useCallback((found: Mark, force: boolean, keepalive: boolean): Promise<void> => {
    const { id } = found;
    if (creatingRef.current.has(id)) return notePromisesRef.current.get(id) ?? Promise.resolve();
    const draft = noteDraftsRef.current.get(id);
    const mark = withDraftText(found, draft);
    if (!force && !mark.note?.text.trim()) return Promise.resolve();
    creatingRef.current.add(id);
    const create = client.postNote(mark, noteFrame(historyRef.current.present, mark), keepalive, noteView(mark)).then((saved) => {
      creatingRef.current.delete(id);
      if (saved) return adoptCreatedNote(found, draft, saved);
      failedNotesRef.current.add(id);
      failedCreatesRef.current.set(id, mark);
      return undefined;
    });
    return trackSave(id, create);
  }, [adoptCreatedNote, client, historyRef, trackSave]);

  const updateNote = useCallback((found: Mark, keepalive: boolean): Promise<void> => {
    const { id } = found;
    const mark = withDraftText(found, noteDraftsRef.current.get(id));
    const save = client.updateNote(mark, noteFrame(historyRef.current.present, mark), keepalive).then((ok) => {
      if (ok) failedNotesRef.current.delete(id);
      else failedNotesRef.current.add(id);
    });
    return trackSave(id, save);
  }, [client, historyRef, trackSave]);

  const saveAfterCanvas = useCallback((id: string, force: boolean): Promise<void> => {
    flushCanvas(false);
    return trackSave(id, canvas.savesSettled().then(() => {
      if (canvas.lastSaveFailed()) {
        failedNotesRef.current.add(id);
        return;
      }
      return persistNoteRef.current(id, force);
    }));
  }, [canvas, flushCanvas, trackSave]);

  const noteToSave = useCallback((id: string): Mark | undefined => {
    const shown = historyRef.current.present.marks.find((m) => m.id === id);
    return shown && shown.status !== "resolved" ? shown : failedCreatesRef.current.get(id);
  }, [historyRef]);

  const persistNote = useCallback((id: string, force = false, keepalive = false): Promise<void> => {
    const found = noteToSave(id);
    if (!client.online || !found?.note) return Promise.resolve();
    const canvasBusy = canvas.hasUnsentEdits() || canvas.isSaveInFlight();
    if (!keepalive && canvasBusy && pinsToCanvas(found)) return saveAfterCanvas(id, force);
    return isLocalId(id) ? createNote(found, force, keepalive) : updateNote(found, keepalive);
  }, [canvas, client, createNote, noteToSave, saveAfterCanvas, updateNote]);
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

  const flushNotes = useCallback((keepalive: boolean) => {
    const timers = noteTimersRef.current;
    for (const [id, timer] of timers) {
      clearTimeout(timer);
      timers.delete(id);
      void persistNoteRef.current(id, false, keepalive);
    }
  }, []);

  return {
    noteDraftsRef,
    noteTimersRef,
    failedNotesRef,
    failedCreatesRef,
    notePromisesRef,
    persistNoteRef,
    syncNote,
    endNoteEdit,
    pendingNoteIds,
    syncChangedNotes,
    flushNotes,
  };
}

export type NoteSaves = ReturnType<typeof useNoteSaves>;
