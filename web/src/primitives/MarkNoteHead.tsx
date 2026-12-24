import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import type { Mark } from "../types";
import type { NoteSendState } from "../engine/sentNotes";
import { Icon } from "./icons";
import { MarkNoteSendButton, MarkNoteCopyButton } from "./MarkNoteAgentButtons";
import { NOTE_SEND_TEXT, MarkNoteBadges } from "./MarkNoteBadges";

export function MarkNoteHead({
  mark,
  sendState,
  unsendable,
  onResolve,
  onCopyForAgent,
  onSend,
  onPointerDown,
}: {
  readonly mark: Mark;
  readonly sendState: NoteSendState | undefined;
  readonly unsendable: boolean;
  readonly onResolve: (id: string) => void;
  readonly onCopyForAgent: (id: string) => Promise<boolean>;
  readonly onSend: ((id: string) => Promise<boolean>) | undefined;
  readonly onPointerDown: (id: string, e: ReactPointerEvent<HTMLDivElement>) => void;
}): ReactElement {
  const human = mark.authorKind !== "agent";
  const send = human && sendState ? NOTE_SEND_TEXT[sendState] : undefined;
  return (
    <div className="mark-note__head" data-note-handle="" onPointerDown={(e) => onPointerDown(mark.id, e)}>
      <MarkNoteBadges mark={mark} send={send} />
      {human && onSend && sendState !== "answered" && (
        <MarkNoteSendButton
          label={mark.label}
          sendState={sendState}
          title={unsendable ? "Write the note first" : (send?.title ?? "Send note to agent")}
          disabled={unsendable}
          onSend={() => onSend(mark.id)}
        />
      )}
      <MarkNoteCopyButton label={mark.label} disabled={unsendable} onCopy={() => onCopyForAgent(mark.id)} />
      <button
        type="button"
        className="mark-note__resolve mark-note__done"
        title={mark.status === "addressed" ? "Accept & resolve mark" : "Resolve mark"}
        aria-label={`Resolve ${mark.label}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onResolve(mark.id)}
      >
        <Icon name="check" size={16} />
        <span className="mark-note__action">Resolve</span>
      </button>
    </div>
  );
}
