import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Mark, MarkDisplayStatus } from "../types";
import type { Point } from "../../../src/domain/geo";
import { Icon, MorphIcon } from "../components/icons";
import { zoomShortcut } from "../engine/interaction";
import { agentBadge, elementBadge, isLocalNoteId, lineRangeLabel, markRef, noteKey, noteKeyAction, type NoteCommitVia, type NoteResizeEdge, type NoteSendState } from "../engine/notes";

/** Middle / right drags and the Hand tool (Space included) pan the canvas right through a note; other presses stay on it. */
const panPassesThrough = (e: ReactPointerEvent<HTMLElement>): boolean =>
  e.button === 1 || e.button === 2 || e.currentTarget.closest('.canvas[data-tool="hand"]') !== null;

const STATUS_TEXT: Record<MarkDisplayStatus, string> = {
  open: "Open — waiting on an agent",
  seen: "Seen by an agent",
  working: "An agent is working on it",
  addressed: "Addressed — ready for your review",
  resolved: "Resolved",
};

const SEND_TEXT: Record<NoteSendState, { readonly chip: string; readonly title: string }> = {
  draft: { chip: "Draft", title: "Draft · not sent to an agent yet" },
  sent: { chip: "Sent", title: "Sent to agent · click to send again" },
  edited: { chip: "Edited", title: "Edited since it was sent · click to send the new text" },
};
/** How long the Copy and Send buttons hold their confirmation icon. */
const CONFIRM_MS = 1400;

interface MarkNoteProps {
  readonly mark: Mark;
  /** World top-left of the note. */
  readonly at: Point;
  readonly autoFocus?: boolean;
  readonly selected?: boolean;
  /** Draft, sent, or edited since it was sent; human notes only. */
  readonly sendState?: NoteSendState;
  /** Live textarea value on every keystroke; the parent debounces `PATCH /v1/marks/:id`. */
  readonly onInput: (id: string, text: string) => void;
  /** An edit ended; `touched` is true once the human has typed into this note. */
  readonly onCommit: (id: string, text: string, via: NoteCommitVia, touched: boolean) => void;
  /** The textarea took or lost focus; `key` is the note's stable `noteKey`. */
  readonly onEditing?: (key: string, editing: boolean) => void;
  readonly onResolve: (id: string) => void;
  /** Copies a paste block (mark, card, element, note text) the human can hand straight to an agent; resolves true once copied. */
  readonly onCopyForAgent: (id: string) => Promise<boolean>;
  /** Sends just this open human note to subscribed agents (`POST /v1/feedback/submit`); resolves true once sent. */
  readonly onSend?: (id: string) => Promise<boolean>;
  /** Header press: drag to move, release in place to select. */
  readonly onHeadPointerDown: (id: string, e: ReactPointerEvent<HTMLDivElement>) => void;
  /** Edge or corner handle press: drag resizes the note in world units. */
  readonly onResizePointerDown: (id: string, edge: NoteResizeEdge, e: ReactPointerEvent<HTMLDivElement>) => void;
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

/**
 * Sticky note: card-anchored margin note or free-floating on the floor. Grows with its text, inside any manual
 * size dragged from its right edge, bottom edge, or corner. Enter or Cmd/Ctrl+Enter saves, Shift+Enter adds a line,
 * Tab saves and spawns the next one, Escape cancels the edit. Its tone is picked in the toolbar, also mid-edit.
 */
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
  /** A key already ended this edit, so the blur it causes must not commit a second time. */
  const endedRef = useRef(false);
  const [blank, setBlank] = useState(() => text.trim() === "");
  const [sending, setSending] = useState<"idle" | "busy" | "done">("idle");
  const [copied, setCopied] = useState(false);
  const confirmTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = confirmTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, []);
  /** Runs `after` once the confirmation icon has been on screen for `CONFIRM_MS`. */
  const afterConfirm = (after: () => void): void => {
    const timer = setTimeout(() => {
      confirmTimersRef.current.delete(timer);
      after();
    }, CONFIRM_MS);
    confirmTimersRef.current.add(timer);
  };

  useEffect(() => {
    if (autoFocus) textRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // Uncontrolled while focused so SSE refreshes never fight the cursor; external text lands once the human looks away.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    if (document.activeElement !== el && el.value !== text) el.value = text;
    if (document.activeElement !== el) setBlank(text.trim() === "");
    autoGrow(el);
  }, [text, w]);

  /** Ends the edit from the keyboard: the note saves or reverts first, then gives up focus without a second commit. */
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

  // An unsaved note with no text has nothing an agent could read; every other note can be sent or copied.
  const unsendable = blank && isLocalNoteId(mark.id);
  const human = mark.authorKind !== "agent";
  const send = human && sendState ? SEND_TEXT[sendState] : undefined;
  const sendIcon = sending === "busy" ? "spinner" : sending === "done" ? "check" : "send";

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
          <span className={`mark-dot mark-dot--${mark.status}`} title={STATUS_TEXT[mark.status]} aria-label={STATUS_TEXT[mark.status]} role="img" />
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
          {human && onSend && (
            <button
              type="button"
              className="mark-note__resolve mark-note__send"
              data-mark-send=""
              data-sent={sendState === "sent" ? "true" : undefined}
              data-busy={sending === "busy" || undefined}
              disabled={unsendable || sending === "busy"}
              title={unsendable ? "Write the note first" : (send?.title ?? "Send note to agent")}
              aria-label={sendState === "draft" || !sendState ? `Send ${mark.label} to agent` : `Re-send ${mark.label} to agent`}
              aria-busy={sending === "busy"}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setSending("busy");
                void onSend(mark.id).then((ok) => {
                  setSending(ok ? "done" : "idle");
                  if (ok) afterConfirm(() => setSending("idle"));
                });
              }}
            >
              <MorphIcon name={sendIcon} names={["send", "spinner", "check"]} size={14} />
            </button>
          )}
          <button
            type="button"
            className="mark-note__resolve mark-note__copy"
            data-copied={copied || undefined}
            disabled={unsendable}
            title={copied ? "Copied" : "Copy for agent"}
            aria-label={`Copy ${mark.label} for agent`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              void onCopyForAgent(mark.id).then((ok) => {
                setCopied(ok);
                if (ok) afterConfirm(() => setCopied(false));
              });
            }}
          >
            <MorphIcon name={copied ? "check" : "copy"} names={["copy", "check"]} size={14} />
          </button>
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
            // The window lost focus, not the note: the caret comes back with the window, so the edit stays open.
            if (!document.hasFocus()) return;
            onEditing?.(key, false);
            if (endedRef.current) return;
            onCommit(mark.id, e.currentTarget.value, "blur", touchedRef.current);
          }}
          onKeyDown={(e) => {
            // Cmd/Ctrl +, - and 0 zoom the canvas even mid-edit; every other key stays inside the note.
            if (zoomShortcut(e) !== null) return;
            e.stopPropagation();
            const action = noteKeyAction({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing });
            if (!action) return;
            e.preventDefault();
            endEdit(e.currentTarget, action);
          }}
        />
        {mark.replies && (
          <div className="mark-note__thread" role="log" aria-label={`${mark.label} replies`}>
            {mark.replies.map((reply, i) => (
              <div key={`${reply.at ?? ""}:${i}`} className="mark-note__reply">
                <span className="mark-note__reply-by">
                  {reply.instance}
                  {reply.status && <span className="mark-note__reply-status"> · {reply.status}</span>}
                </span>
                <p className="mark-note__reply-body">{reply.body}</p>
              </div>
            ))}
          </div>
        )}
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
