import { useCallback } from "react";
import { changedIncomingEdges } from "../engine/server-sync/boardRefresh";
import { reconcileBoard } from "../engine/server-sync/boardRebase";
import { commitVersioned, mapVersioned, replacePresent, stepVersioned } from "../engine/boardHistory";
import { changedFrames } from "../engine/cardMoves";
import { isLocalNoteId as isLocalId } from "../engine/notes";
import { detachOrphanNotes, movedTargetNotes } from "../engine/noteFollowing";
import { resolveBindingsFrom } from "../engine/followBindings";
import type { Board, InkShape, SectionAnchor } from "../types";
import { PENDING_CARD_PREFIX } from "../engine/pendingCards";
import type { BoardSession } from "./boardSession";

export function useBoardEdits(session: BoardSession) {
  const { client, historyRef, draftRef, setHistory, setDraft } = session;
  const { scheduleCanvas } = session.canvas;
  const { syncNote, syncChangedNotes } = session.noteSaves;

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
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);

  return { commitBoard, patchShapeAnchor, fitShapes, undo, redo, tagMarkInk };
}
