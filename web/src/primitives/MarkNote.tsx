import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Mark, MarkDisplayStatus } from "../types";
import type { Point } from "../../../src/domain/geo";
import { Icon, MorphIcon } from "../components/icons";
import { zoomShortcut } from "../engine/shortcuts";
import { agentBadge, elementBadge, lineRangeLabel } from "../engine/agentPaste";
import { isLocalNoteId, markRef, noteKey } from "../engine/notes";
import { noteKeyAction, type NoteCommitVia } from "../engine/noteEditing";
import type { NoteResizeEdge } from "../engine/notePlacement";
import type { NoteSendState } from "../engine/sentNotes";

const panPassesThrough = (e: ReactPointerEvent<HTMLElement>): boolean =>
  e.button === 1 || e.button === 2 || e.currentTarget.closest('.canvas[data-tool="hand"]') !== null;

const NOTE_STATUS_TEXT: Record<MarkDisplayStatus, string> = {
  open: "Open — waiting on an agent",
  seen: "Seen by an agent",
  working: "An agent is working on it",
  addressed: "Addressed — ready for your review",
  resolved: "Resolved",
};

const NOTE_SEND_TEXT: Record<NoteSendState, { readonly chip: string; readonly title: string }> = {
  draft: { chip: "Draft", title: "Draft · not sent to an agent yet" },
  sent: { chip: "Sent", title: "Sent to agent · click to send again" },
  edited: { chip: "Edited", title: "Edited since it was sent · click to send the new text" },
};
const CONFIRM_MS = 1400;

function useNoteConfirmTimers() {
  const confirmTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = confirmTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, []);
  const afterConfirm = (after: () => void): void => {
    const timer = setTimeout(() => {
      confirmTimersRef.current.delete(timer);
      after();
    }, CONFIRM_MS);
    confirmTimersRef.current.add(timer);
  };
  return afterConfirm;
}

interface MarkNoteProps {
  readonly mark: Mark;
  readonly at: Point;
  readonly autoFocus?: boolean;
  readonly selected?: boolean;
  readonly sendState?: NoteSendState;
  readonly onInput: (id: string, text: string) => void;
  readonly onCommit: (id: string, text: string, via: NoteCommitVia, touched: boolean) => void;
  readonly onEditing?: (key: string, editing: boolean) => void;
  readonly onResolve: (id: string) => void;
  readonly onCopyForAgent: (id: string) => Promise<boolean>;
  readonly onSend?: (id: string) => Promise<boolean>;
  readonly onHeadPointerDown: (id: string, e: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onResizePointerDown: (id: string, edge: NoteResizeEdge, e: ReactPointerEvent<HTMLDivElement>) => void;
}

function MarkNoteBadges({ mark, send }: { readonly mark: Mark; readonly send: (typeof NOTE_SEND_TEXT)[NoteSendState] | undefined }): ReactElement {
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
        <span className={`mark-note__status mark-note__status--${mark.status}`}>{mark.status}</span>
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

type NoteSendProgress = "idle" | "busy" | "done";

function MarkNoteSendButton({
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
  const sendIcon = sending === "busy" ? "spinner" : sending === "done" ? "check" : "send";
  return (
    <button
      type="button"
      className="mark-note__resolve mark-note__send"
      data-mark-send=""
      data-sent={sendState === "sent" ? "true" : undefined}
      data-busy={sending === "busy" || undefined}
      disabled={disabled}
      title={title}
      aria-label={sendState === "draft" || !sendState ? `Send ${label} to agent` : `Re-send ${label} to agent`}
      aria-busy={sending === "busy"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onSend}
    >
      <MorphIcon name={sendIcon} names={["send", "spinner", "check"]} size={14} />
    </button>
  );
}

function MarkNoteCopyButton({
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

function MarkNoteReplies({ label, replies }: { readonly label: string; readonly replies: NonNullable<Mark["replies"]> }): ReactElement {
  return (
    <div className="mark-note__thread" role="log" aria-label={`${label} replies`}>
      {replies.map((reply, i) => (
        <div key={`${reply.at ?? ""}:${i}`} className="mark-note__reply">
          <span className="mark-note__reply-by">
            {reply.instance}
            {reply.status && <span className="mark-note__reply-status"> · {reply.status}</span>}
          </span>
          <p className="mark-note__reply-body">{reply.body}</p>
        </div>
      ))}
    </div>
  );
}

const RESIZE_EDGES: readonly NoteResizeEdge[] = ["e", "s", "se"];
const RESIZE_LABEL: Record<NoteResizeEdge, string> = { e: "Resize width", s: "Resize height", se: "Resize note" };

const nativeSizing = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");
export function autoGrow(el: HTMLTextAreaElement): void {
  if (nativeSizing) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function markNotePropsEqual(a: MarkNoteProps, b: MarkNoteProps): boolean {
  return (
    a.mark === b.mark &&
    a.at.x === b.at.x &&
    a.at.y === b.at.y &&
    a.autoFocus === b.autoFocus &&
    a.selected === b.selected &&
    a.sendState === b.sendState &&
    a.onInput === b.onInput &&
    a.onCommit === b.onCommit &&
    a.onEditing === b.onEditing &&
    a.onResolve === b.onResolve &&
    a.onCopyForAgent === b.onCopyForAgent &&
    a.onSend === b.onSend &&
    a.onHeadPointerDown === b.onHeadPointerDown &&
    a.onResizePointerDown === b.onResizePointerDown
  );
}

export const MarkNote = memo(function MarkNote({
  mark,
  at,
  autoFocus = false,
  selected = false,
  sendState,
  onInput,
  onCommit,
  onEditing,
  onResolve,
  onCopyForAgent,
  onSend,
  onHeadPointerDown,
  onResizePointerDown,
}: MarkNoteProps): ReactElement | null {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const text = mark.note?.text ?? "";
  const tone = mark.note?.tone ?? "default";
  const w = mark.note?.w;
  const h = mark.note?.h;
  const key = noteKey(mark);
  const touchedRef = useRef(false);
  const endedRef = useRef(false);
  const [blank, setBlank] = useState(() => text.trim() === "");
  const [sending, setSending] = useState<NoteSendProgress>("idle");
  const [copied, setCopied] = useState(false);
  const afterConfirm = useNoteConfirmTimers();

  useEffect(() => {
    if (autoFocus) textRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    if (document.activeElement !== el && el.value !== text) el.value = text;
    if (document.activeElement !== el) setBlank(text.trim() === "");
    autoGrow(el);
  }, [text, w]);

  const endEdit = (el: HTMLTextAreaElement, via: Exclude<NoteCommitVia, "blur">): void => {
    if (via === "cancel") {
      el.value = text;
      autoGrow(el);
      setBlank(text.trim() === "");
    }
    endedRef.current = true;
    onCommit(mark.id, el.value, via, touchedRef.current);
    if (via !== "tab") el.blur();
  };

  const unsendable = blank && isLocalNoteId(mark.id);
  const human = mark.authorKind !== "agent";
  const send = human && sendState ? NOTE_SEND_TEXT[sendState] : undefined;

  if (!mark.note || mark.status === "resolved") return null;
  return (
    <div
      className="mark-note"
      style={{ transform: `translate3d(${at.x}px, ${at.y}px, 0)`, width: w, minHeight: h }}
      data-mark-id={mark.id}
      data-status={mark.status}
      data-tone={tone}
      data-sized={w !== undefined || undefined}
      data-free={markRef(mark) === null || undefined}
      data-target-kind={markRef(mark)?.kind}
      data-author-kind={mark.authorKind}
      data-send-state={human ? sendState : undefined}
      data-selected={selected || undefined}
      tabIndex={-1}
      onPointerDown={(e) => {
        if (!panPassesThrough(e)) e.stopPropagation();
      }}
    >
      <div className="mark-note__inner">
        <div className="mark-note__head" data-note-handle="" onPointerDown={(e) => onHeadPointerDown(mark.id, e)}>
          <MarkNoteBadges mark={mark} send={send} />
          {human && onSend && (
            <MarkNoteSendButton
              label={mark.label}
              sendState={sendState}
              title={unsendable ? "Write the note first" : (send?.title ?? "Send note to agent")}
              sending={sending}
              disabled={unsendable || sending === "busy"}
              onSend={() => {
                setSending("busy");
                void onSend(mark.id).then((ok) => {
                  setSending(ok ? "done" : "idle");
                  if (ok) afterConfirm(() => setSending("idle"));
                });
              }}
            />
          )}
          <MarkNoteCopyButton
            label={mark.label}
            copied={copied}
            disabled={unsendable}
            onCopy={() => {
              void onCopyForAgent(mark.id).then((ok) => {
                setCopied(ok);
                if (ok) afterConfirm(() => setCopied(false));
              });
            }}
          />
          <button
            type="button"
            className="mark-note__resolve mark-note__done"
            title={mark.status === "addressed" ? "Accept & resolve mark" : "Resolve mark"}
            aria-label={`Resolve ${mark.label}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onResolve(mark.id)}
          >
            <Icon name="check" size={16} />
          </button>
        </div>
        <textarea
          ref={textRef}
          className="mark-note__text"
          rows={1}
          defaultValue={text}
          placeholder="write a note…"
          aria-label={`${mark.label} note`}
          spellCheck={false}
          onInput={(e) => {
            touchedRef.current = true;
            endedRef.current = false;
            autoGrow(e.currentTarget);
            setBlank(e.currentTarget.value.trim() === "");
            onInput(mark.id, e.currentTarget.value);
          }}
          onFocus={() => {
            endedRef.current = false;
            onEditing?.(key, true);
          }}
          onBlur={(e) => {
            if (!document.hasFocus()) return;
            onEditing?.(key, false);
            if (endedRef.current) return;
            onCommit(mark.id, e.currentTarget.value, "blur", touchedRef.current);
          }}
          onKeyDown={(e) => {
            if (zoomShortcut(e) !== null) return;
            e.stopPropagation();
            const action = noteKeyAction({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing });
            if (!action) return;
            e.preventDefault();
            endEdit(e.currentTarget, action);
          }}
        />
        {mark.replies && <MarkNoteReplies label={mark.label} replies={mark.replies} />}
      </div>
      {RESIZE_EDGES.map((edge) => (
        <div
          key={edge}
          className="mark-note__resize"
          data-note-resize={edge}
          role="separator"
          aria-label={RESIZE_LABEL[edge]}
          onPointerDown={(e) => onResizePointerDown(mark.id, edge, e)}
        />
      ))}
    </div>
  );
}, markNotePropsEqual);
