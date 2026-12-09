import { memo, useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Mark, MarkStatus, Point } from "../types";
import { Icon } from "../components/icons";
import { agentBadge, elementBadge, lineRangeLabel, markRef, noteKeyAction, type NoteResizeEdge } from "../engine/notes";

/** Middle / right drags and the Hand tool (Space included) pan the canvas right through a note; other presses stay on it. */
const panPassesThrough = (e: ReactPointerEvent<HTMLElement>): boolean =>
  e.button === 1 || e.button === 2 || e.currentTarget.closest('.canvas[data-tool="hand"]') !== null;

const STATUS_TEXT: Record<MarkStatus, string> = {
  open: "Open — waiting on an agent",
  seen: "Seen by an agent",
  working: "An agent is working on it",
  addressed: "Addressed — ready for your review",
  resolved: "Resolved",
};

/** `tab` commits and asks for a fresh note 16px to the right; `blur` covers Enter, Escape, and clicking away. */
export type NoteCommitVia = "blur" | "tab";

interface MarkNoteProps {
  readonly mark: Mark;
  /** World top-left of the note. */
  readonly at: Point;
  readonly autoFocus?: boolean;
  readonly selected?: boolean;
  /** Live textarea value on every keystroke; the parent debounces `PATCH /v1/marks/:id`. */
  readonly onInput: (id: string, text: string) => void;
  readonly onCommit: (id: string, text: string, via: NoteCommitVia) => void;
  readonly onResolve: (id: string) => void;
  /** Copies a paste block (mark, card, element, note text) the human can hand straight to an agent. */
  readonly onCopyForAgent: (id: string) => void;
  /** Sends just this open human note to subscribed agents (`POST /v1/feedback/submit`). */
  readonly onSend?: (id: string) => void;
  /** Header press: drag to move, release in place to select. */
  readonly onHeadPointerDown: (id: string, e: ReactPointerEvent<HTMLDivElement>) => void;
  /** Edge or corner handle press: drag resizes the note in world units. */
  readonly onResizePointerDown: (id: string, edge: NoteResizeEdge, e: ReactPointerEvent<HTMLDivElement>) => void;
}

const RESIZE_EDGES: readonly NoteResizeEdge[] = ["e", "s", "se"];
const RESIZE_LABEL: Record<NoteResizeEdge, string> = { e: "Resize width", s: "Resize height", se: "Resize note" };

export function autoGrow(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/**
 * Sticky note: card-anchored margin note or free-floating on the floor. Grows with its text, inside any manual
 * size dragged from its right edge, bottom edge, or corner. Enter commits, Shift+Enter adds a line, Tab commits
 * and spawns the next one, Escape leaves. Its tone is picked in the toolbar.
 */
export const MarkNote = memo(function MarkNote({
  mark,
  at,
  autoFocus = false,
  selected = false,
  onInput,
  onCommit,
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

  useEffect(() => {
    if (autoFocus) textRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // Uncontrolled while focused so SSE refreshes never fight the cursor; external text lands once the human looks away.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    if (document.activeElement !== el && el.value !== text) el.value = text;
    autoGrow(el);
  }, [text, w]);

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
          {mark.authorKind !== "agent" && onSend && (
            <button
              type="button"
              className="mark-note__resolve mark-note__send"
              data-mark-send=""
              data-sent={mark.submittedAt ? "true" : undefined}
              title={mark.submittedAt ? "Sent to agent · click to send again" : "Send note to agent"}
              aria-label={mark.submittedAt ? `Re-send ${mark.label} to agent` : `Send ${mark.label} to agent`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onSend(mark.id)}
            >
              <Icon name="send" size={14} />
            </button>
          )}
          <button
            type="button"
            className="mark-note__resolve mark-note__copy"
            title="Copy for agent"
            aria-label={`Copy ${mark.label} for agent`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onCopyForAgent(mark.id)}
          >
            <Icon name="copy" size={14} />
          </button>
          <button
            type="button"
            className="mark-note__resolve"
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
            autoGrow(e.currentTarget);
            onInput(mark.id, e.currentTarget.value);
          }}
          onBlur={(e) => onCommit(mark.id, e.currentTarget.value, "blur")}
          onKeyDown={(e) => {
            e.stopPropagation();
            const action = noteKeyAction({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing });
            if (!action) return;
            e.preventDefault();
            if (action === "tab") onCommit(mark.id, e.currentTarget.value, "tab");
            else e.currentTarget.blur();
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
});
