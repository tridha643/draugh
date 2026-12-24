import { useState, type ReactElement } from "react";
import { MorphIcon } from "./icons";
import type { NoteSendState } from "../engine/sentNotes";
import { useNoteConfirmTimers } from "./useNoteConfirmTimers";

type NoteSendProgress = "idle" | "busy" | "done";

export function MarkNoteSendButton({
  label,
  sendState,
  title,
  disabled,
  onSend,
}: {
  readonly label: string;
  readonly sendState: NoteSendState | undefined;
  readonly title: string;
  readonly disabled: boolean;
  readonly onSend: () => Promise<boolean>;
}): ReactElement {
  const [sending, setSending] = useState<NoteSendProgress>("idle");
  const afterConfirm = useNoteConfirmTimers();
  const sendIcon = sending === "busy" ? "spinner" : sending === "done" ? "check" : "sendUp";
  return (
    <button
      type="button"
      className="mark-note__resolve mark-note__send"
      data-mark-send=""
      data-sent={sendState === "sent" ? "true" : undefined}
      data-busy={sending === "busy" || undefined}
      disabled={disabled || sending === "busy"}
      title={title}
      aria-label={sendState === "draft" || !sendState ? `Send ${label} to agent` : `Re-send ${label} to agent`}
      aria-busy={sending === "busy"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => {
        setSending("busy");
        void onSend().then((ok) => {
          setSending(ok ? "done" : "idle");
          if (ok) afterConfirm(() => setSending("idle"));
        });
      }}
    >
      <MorphIcon name={sendIcon} names={["sendUp", "spinner", "check"]} size={14} />
      {sendState !== "sent" && <span className="mark-note__action">Send</span>}
    </button>
  );
}

export function MarkNoteCopyButton({
  label,
  disabled,
  onCopy,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onCopy: () => Promise<boolean>;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const afterConfirm = useNoteConfirmTimers();
  return (
    <button
      type="button"
      className="mark-note__resolve mark-note__copy"
      data-copied={copied || undefined}
      disabled={disabled}
      title={copied ? "Copied" : "Copy for agent"}
      aria-label={`Copy ${label} for agent`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => {
        void onCopy().then((ok) => {
          setCopied(ok);
          if (ok) afterConfirm(() => setCopied(false));
        });
      }}
    >
      <MorphIcon name={copied ? "check" : "copy"} names={["copy", "check"]} size={14} />
    </button>
  );
}
