import { useCallback, useRef, useState } from "react";
import type { SubmitFeedbackRequest } from "../engine/server-sync/deskClient";
import { mapVersioned } from "../engine/boardHistory";
import { isLocalNoteId as isLocalId } from "../engine/notes";
import { loadSentTexts, saveSentTexts, submitScope } from "../engine/sentNotes";
import type { Board, Mark } from "../types";
import type { BoardSession } from "./boardSession";

const SETTLE_ROUNDS = 6;

const isRequested = (mark: Mark, requested: readonly string[] | undefined): boolean =>
  !requested || requested.includes(mark.id) || (mark.clientKey !== undefined && requested.includes(mark.clientKey));

const isUnsentNote = (mark: Mark): boolean => !mark.submittedAt && mark.status === "open" && mark.authorKind !== "agent";

const stampSubmitted = (board: Board, submitted: ReadonlySet<string>, submittedAt: string): Board => {
  let changed = false;
  const marks = board.marks.map((m) => {
    if (!submitted.has(m.id) || m.submittedAt === submittedAt) return m;
    changed = true;
    return { ...m, submittedAt };
  });
  return changed ? { ...board, marks } : board;
};

export function useFeedbackSubmit(session: BoardSession, boardId: string, flushPending: (keepalive: boolean) => void) {
  const { client, canvas, historyRef, draftRef, setHistory, setDraft } = session;
  const { noteDraftsRef, noteTimersRef, failedNotesRef, notePromisesRef, persistNoteRef } = session.noteSaves;

  const isUnsaved = useCallback(
    (mark: Mark, requested: readonly string[] | undefined) =>
      mark.status === "open" && isRequested(mark, requested) && failedNotesRef.current.has(mark.id),
    [failedNotesRef],
  );

  const resendFailedNotes = useCallback((requested: readonly string[] | undefined) => {
    for (const mark of historyRef.current.present.marks) {
      if (isUnsaved(mark, requested) && !isLocalId(mark.id) && !noteTimersRef.current.has(mark.id) && !notePromisesRef.current.has(mark.id)) {
        void persistNoteRef.current(mark.id);
      }
    }
  }, [historyRef, isUnsaved, notePromisesRef, noteTimersRef, persistNoteRef]);

  const createLocalNotes = useCallback((requested: readonly string[] | undefined) => {
    for (const m of historyRef.current.present.marks) {
      if (isLocalId(m.id) && isRequested(m, requested) && !notePromisesRef.current.has(m.id)) void persistNoteRef.current(m.id);
    }
  }, [historyRef, notePromisesRef, persistNoteRef]);

  const settleNotes = useCallback(async (requested?: readonly string[]): Promise<boolean> => {
    canvas.retryFailedSave();
    resendFailedNotes(requested);
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      flushPending(false);
      createLocalNotes(requested);
      await Promise.all([canvas.savesSettled(), ...notePromisesRef.current.values()]);
      if (noteTimersRef.current.size === 0 && notePromisesRef.current.size === 0 && !canvas.hasUnsentEdits()) {
        return !canvas.lastSaveFailed() && !historyRef.current.present.marks.some((mark) => isUnsaved(mark, requested));
      }
    }
    return false;
  }, [canvas, createLocalNotes, flushPending, historyRef, isUnsaved, notePromisesRef, noteTimersRef, resendFailedNotes]);

  const [sentTexts, setSentTexts] = useState<ReadonlyMap<string, string>>(() => loadSentTexts(boardId));
  const sentTextsRef = useRef(sentTexts);
  sentTextsRef.current = sentTexts;

  const rememberSentTexts = useCallback((submitted: ReadonlySet<string>, sent: ReadonlyMap<string, string>) => {
    const remembered = new Map<string, string>();
    for (const { id } of historyRef.current.present.marks) {
      const text = submitted.has(id) ? sent.get(id) : sentTextsRef.current.get(id);
      if (text !== undefined) remembered.set(id, text);
    }
    sentTextsRef.current = remembered;
    setSentTexts(remembered);
    saveSentTexts(boardId, remembered);
  }, [boardId, historyRef]);

  const submitFeedback = useCallback(
    async (req: SubmitFeedbackRequest = {}) => {
      if (!client.online) return null;
      if (!(await settleNotes(req.markIds))) return null;
      const { marks, seq } = historyRef.current.present;
      const scope = submitScope(req.markIds, marks);
      if (scope.kind === "none") return { seq, submittedAt: "", markIds: [], count: 0 };
      const sent = new Map(marks.map((m) => [m.id, noteDraftsRef.current.get(m.id) ?? m.note?.text ?? ""]));
      const ids = scope.kind === "marks" ? scope.ids : marks.filter(isUnsentNote).map(m => m.id);
      const result = await client.submitFeedback(
        scope.kind === "marks" ? { ...req, markIds: scope.ids } : req,
        JSON.stringify(ids.map(id => [id, sent.get(id)])),
      );
      if (!result) return null;
      const submitted = new Set(result.markIds);
      const stamp = (b: Board): Board => stampSubmitted(b, submitted, result.submittedAt);
      setHistory(mapVersioned(historyRef.current, stamp));
      if (draftRef.current) setDraft(stamp(draftRef.current));
      rememberSentTexts(submitted, sent);
      return result;
    },
    [client, draftRef, historyRef, noteDraftsRef, rememberSentTexts, setDraft, setHistory, settleNotes],
  );

  return { settleNotes, sentTexts, submitFeedback };
}
