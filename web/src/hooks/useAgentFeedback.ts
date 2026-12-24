import { useCallback, useEffect, useRef, useState } from "react";
import { isPromptMuted, mutePrompts, PROMPT_MUTE_MS, promptConfirmText, promptNoteText, type PromptMutes } from "../engine/cardPrompts";
import { writeClipboard } from "../engine/clipboard";
import { queryNoteEl } from "./canvasElements";
import { agentPasteBlock } from "../engine/agentPaste";
import { clearNoteSpot, noteOffsetAt } from "../engine/notePlacement";
import { findNote } from "../engine/notes";
import { openNoteMark, withNoteMark, noteObstacles, PICKED_NOTE_DX } from "./newNotes";
import type { BoardStateHandle } from "./boardStateHandle";
import { NO_ACCESS_TEXT } from "../engine/chrome";

export interface AgentFeedback {
  readonly sendingReview: boolean;
  readonly reviewStatus: string | null;
  readonly onCardPrompt: (cardId: string, text: string) => void;
  readonly onSubmitReview: () => Promise<void>;
  readonly onSendMark: (id: string) => Promise<boolean>;
  readonly onCopyForAgent: (id: string) => Promise<boolean>;
}

// why: a denied visitor reached the server but lacks access, so "Offline" points them the wrong way.
function notSentText(boardState: BoardStateHandle, offline: string): string {
  return boardState.status === "denied" ? NO_ACCESS_TEXT : offline;
}

export function useAgentFeedback(
  stateRef: React.RefObject<BoardStateHandle>,
  worldRef: React.RefObject<HTMLElement | null>,
  showToast: (text: string) => void,
): AgentFeedback {
  const [sendingReview, setSendingReview] = useState(false);
  const [receipt, setReceipt] = useState<{ seq: number; board: string } | null>(null);
  const [reviewStatus, setReviewStatus] = useState<string | null>(null);
  const client = stateRef.current.client;
  useEffect(() => {
    if (!receipt || receipt.board !== client.board) {
      setReviewStatus(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const poll = async () => {
      const status = await client.reviewStatus(receipt.seq);
      if (stopped) return;
      if (status) setReviewStatus({
        saved: "Review saved", checking: "Checking delivery", blocked: "Delivery blocked",
        accepted: "Accepted by T3", read: "Read by agent",
      }[status]);
      if (status === "read" || Date.now() - started > 120000) {
        timer = setTimeout(() => setReviewStatus(null), 5000);
      } else {
        timer = setTimeout(poll, 3000);
      }
    };
    setReviewStatus("Review saved");
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [client, receipt]);
  const promptMutesRef = useRef<PromptMutes>(new Map());

  const onSendMark = useCallback(
    async (id: string, message?: string): Promise<boolean> => {
      const boardState = stateRef.current;
      if (!boardState.client.online) {
        showToast(notSentText(boardState, "Offline — note stays local until reconnected"));
        return false;
      }
      const result = await boardState.submitFeedback({ markIds: [id], message });
      if (!result) showToast("Couldn’t send note to agent");
      else if (result.count === 0) showToast("Nothing sent — this note isn’t saved yet");
      else setReceipt({ seq: result.seq, board: boardState.client.board });
      return result !== null && result.count > 0;
    },
    [showToast, stateRef],
  );

  const onCardPrompt = useCallback(
    (cardId: string, text: string) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      const card = present.cards.find((candidate) => candidate.id === cardId);
      const mutes = promptMutesRef.current;
      if (!card || isPromptMuted(mutes, cardId, Date.now())) return;
      if (!window.confirm(promptConfirmText(card.title, text))) {
        mutePrompts(mutes, cardId, Date.now());
        showToast(`Prompt dismissed · muted “${card.title}” for ${PROMPT_MUTE_MS / 1000}s`);
        return;
      }
      const spot = clearNoteSpot(
        { x: card.frame.x + card.frame.w + PICKED_NOTE_DX, y: card.frame.y },
        noteObstacles(present),
      );
      const mark = openNoteMark(present.marks, cardId, {
        text: promptNoteText(card.title, text),
        ...noteOffsetAt(card.frame, spot),
      });
      boardState.commitBoard(withNoteMark(present, mark));
      void onSendMark(mark.id, text);
    },
    [onSendMark, showToast, stateRef],
  );

  const onSubmitReview = useCallback(async () => {
    const boardState = stateRef.current;
    if (!boardState.client.online) {
      showToast(notSentText(boardState, "Offline — notes stay local until reconnected"));
      return;
    }
    setSendingReview(true);
    try {
      const result = await boardState.submitFeedback();
      if (!result) showToast("Couldn’t send review to agent");
      else if (result.count === 0) showToast("No new notes to send");
      else setReceipt({ seq: result.seq, board: boardState.client.board });
    } finally {
      setSendingReview(false);
    }
  }, [showToast, stateRef]);

  const onCopyForAgent = useCallback(
    async (id: string): Promise<boolean> => {
      const present = stateRef.current.present();
      const mark = findNote(present.marks, id);
      if (!mark) return false;
      const card = present.cards.find((card) => card.id === mark.cardId);
      const copied = await writeClipboard(agentPasteBlock(mark, card?.title ?? null, card?.rev), queryNoteEl(worldRef.current, id));
      showToast(copied ? "Copied — paste it to your agent" : "Couldn’t copy to clipboard");
      return copied;
    },
    [showToast, stateRef, worldRef],
  );

  return {
    sendingReview,
    reviewStatus,
    onCardPrompt,
    onSubmitReview,
    onSendMark,
    onCopyForAgent,
  };
}
