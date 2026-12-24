import type { ReactElement } from "react";
import { MorphIcon } from "./icons";
import type { NoteSendState } from "../engine/sentNotes";

export type NoteSendProgress = "idle" | "busy" | "done";

export function MarkNoteSendButton({
  label,
  sendState,
  title,
  sending,
  disabled,
  onSend,
}: {
  readonly label: string;
  readonly sendState: NoteSendState | undefined;
  readonly title: string;
  readonly sending: NoteSendProgress;
  readonly disabled: boolean;
  readonly onSend: () => void;
}): ReactElement {
  const sendIcon = sending === "busy" ? "spinner" : sending === "done" ? "check" : "sendUp";
  return (
    <button
      type="button"
      className="mark-note__resolve mark-note__send"
      data-mark-send=""
      data-sent={sendState === "sent" || sendState === "answered" ? "true" : undefined}
      data-busy={sending === "busy" || undefined}
      disabled={disabled}
      title={title}
      aria-label={sendState === "draft" || !sendState ? `Send ${label} to agent` : `Re-send ${label} to agent`}
      aria-busy={sending === "busy"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onSend}
    >
      <MorphIcon name={sendIcon} names={["sendUp", "spinner", "check"]} size={14} />
    </button>
  );
}

export function MarkNoteCopyButton({
  label,
  copied,
  disabled,
  onCopy,
}: {
  readonly label: string;
  readonly copied: boolean;
  readonly disabled: boolean;
  readonly onCopy: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="mark-note__resolve mark-note__copy"
      data-copied={copied || undefined}
      disabled={disabled}
      title={copied ? "Copied" : "Copy for agent"}
      aria-label={`Copy ${label} for agent`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onCopy}
    >
      <MorphIcon name={copied ? "check" : "copy"} names={["copy", "check"]} size={14} />
    </button>
  );
}
