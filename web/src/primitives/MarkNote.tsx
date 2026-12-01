import { memo, useEffect, useRef, type ReactElement } from "react";
import { noteAnchor } from "../engine/bindings";
import type { Frame, Mark, MarkStatus } from "../types";
import { Icon } from "../components/icons";

const STATUS_TEXT: Record<MarkStatus, string> = {
  open: "Open — waiting on an agent",
  seen: "Seen by an agent",
  working: "An agent is working on it",
  addressed: "Addressed — ready for your review",
  resolved: "Resolved",
};

interface MarkNoteProps {
  readonly mark: Mark;
  readonly frame: Frame;
  readonly autoFocus?: boolean;
  readonly onText: (id: string, text: string) => void;
  readonly onResolve: (id: string) => void;
}

/** Caveat crimson margin note pinned to its card's top-right corner; text edits inline, ✓ resolves (human-only). */
export const MarkNote = memo(function MarkNote({ mark, frame, autoFocus = false, onText, onResolve }: MarkNoteProps): ReactElement | null {
  const textRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!autoFocus || !textRef.current) return;
    textRef.current.focus();
  }, [autoFocus]);
  if (!mark.note || mark.status === "resolved") return null;
  const at = noteAnchor(frame, mark.note);
  const commit = (): void => {
    const text = textRef.current?.textContent?.trim() ?? "";
    if (text !== mark.note?.text) onText(mark.id, text);
  };
  return (
    <div
      className="mark-note"
      style={{ transform: `translate3d(${at.x}px, ${at.y}px, 0)` }}
      data-mark-id={mark.id}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mark-note__inner">
        <div className="mark-note__head">
          <span className={`mark-dot mark-dot--${mark.status}`} title={STATUS_TEXT[mark.status]} aria-label={STATUS_TEXT[mark.status]} role="img" />
          <span className="mark-note__label">{mark.label}</span>
          <button type="button" className="mark-note__resolve" title="Resolve mark" aria-label={`Resolve ${mark.label}`} onClick={() => onResolve(mark.id)}>
            <Icon name="check" size={16} />
          </button>
        </div>
        <div
          ref={textRef}
          className="mark-note__text"
          contentEditable="plaintext-only"
          suppressContentEditableWarning
          role="textbox"
          aria-label={`${mark.label} note`}
          spellCheck={false}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        >
          {mark.note.text}
        </div>
      </div>
    </div>
  );
});
