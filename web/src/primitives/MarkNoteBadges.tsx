import type { ReactElement } from "react";
import type { Mark, MarkDisplayStatus } from "../types";
import { agentBadge, elementBadge, lineRangeLabel } from "../engine/agentPaste";
import type { NoteSendState } from "../engine/sentNotes";

const NOTE_STATUS_TEXT: Record<MarkDisplayStatus, string> = {
  open: "Open — waiting on an agent",
  seen: "Seen by an agent",
  working: "An agent is working on it",
  addressed: "Addressed — ready for your review",
  resolved: "Resolved",
};

export const NOTE_SEND_TEXT: Record<NoteSendState, { readonly chip: string; readonly title: string }> = {
  draft: { chip: "Draft", title: "Draft · not sent to an agent yet" },
  sent: { chip: "Sent", title: "Sent to agent · click to send again" },
  edited: { chip: "Edited", title: "Edited since it was sent · click to send the new text" },
  answered: { chip: "Sent", title: "Answered · edit the note to send it again" },
};

export function MarkNoteBadges({ mark, send }: { readonly mark: Mark; readonly send: (typeof NOTE_SEND_TEXT)[NoteSendState] | undefined }): ReactElement {
  return (
    <>
      <span className={`mark-dot mark-dot--${mark.status}`} title={NOTE_STATUS_TEXT[mark.status]} aria-label={NOTE_STATUS_TEXT[mark.status]} role="img" />
      <span className="mark-note__label">{mark.label}</span>
      {send && mark.status === "open" && (
        <span className="mark-note__sendstate" title={send.title}>
          {send.chip}
        </span>
      )}
      {mark.authorKind === "agent" && (
        <span className="mark-note__agent" title={mark.author ? `Agent note from ${mark.author}` : "Agent note"}>
          {agentBadge(mark.author)}
        </span>
      )}
      {(mark.status === "addressed" || mark.status === "working") && (
        <span className={`mark-note__status mark-note__status--${mark.status}`} title={send?.title}>{mark.status}</span>
      )}
      {mark.lineRange && (
        <span className="mark-note__lines" title={`Source lines ${mark.lineRange.start} to ${mark.lineRange.end}`}>
          {lineRangeLabel(mark.lineRange)}
        </span>
      )}
      {mark.element && (
        <span className="mark-note__element" title={mark.element.selector}>
          {elementBadge(mark.element.selector)}
        </span>
      )}
    </>
  );
}
