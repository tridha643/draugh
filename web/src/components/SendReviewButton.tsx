import type { ReactElement } from "react";
import { shortcutLabel } from "../hooks/shortcutLabels";
import type { NoteActionsController } from "../hooks/useNoteActions";
import { MorphIcon } from "../primitives/icons";
import type { ConnectionStatus } from "../types";

interface SendReviewButtonProps {
  readonly notes: NoteActionsController;
  readonly readonly: boolean;
  readonly status: ConnectionStatus;
}

export function SendReviewButton({ notes, readonly, status }: SendReviewButtonProps): ReactElement | null {
  // why: a denied visitor can't send, so a working-looking button would only lead to an error.
  if (readonly || status === "denied") return null;
  const unsubmittedCount = notes.unsubmittedMarks.length;
  return (
    <>
      {unsubmittedCount === 0 && notes.reviewStatus && (
        <output className="send-agent-btn review-status" aria-live="polite">{notes.reviewStatus}</output>
      )}
      {unsubmittedCount > 0 && (
        <button
          type="button"
          className="send-agent-btn"
          data-send-agent=""
          data-sending={notes.sendingReview || undefined}
          disabled={notes.sendingReview}
          aria-busy={notes.sendingReview}
          title={`Send open review notes to subscribed agents (Claude Code, Codex, Grok Bot) · ${shortcutLabel("⌘Enter")}`}
          aria-label={`Send ${unsubmittedCount} ${unsubmittedCount === 1 ? "note" : "notes"} to agent`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => void notes.onSubmitReview()}
        >
          <MorphIcon
            name={notes.sendingReview ? "spinner" : "send"}
            names={["send", "spinner"]}
            size={14}
          />
          <span>{notes.sendingReview ? "Sending…" : "Send to agent"}</span>
          <span className="send-agent-btn__count">{unsubmittedCount}</span>
        </button>
      )}
    </>
  );
}
