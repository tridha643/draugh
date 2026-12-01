import { memo, useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { MARK_TONES, type Mark, type MarkStatus, type MarkTone, type Point } from "../types";
import { Icon } from "../components/icons";
import { elementBadge } from "../engine/notes";

const STATUS_TEXT: Record<MarkStatus, string> = {
  open: "Open — waiting on an agent",
  seen: "Seen by an agent",
  working: "An agent is working on it",
  addressed: "Addressed — ready for your review",
  resolved: "Resolved",
};

const TONE_LABELS: Record<MarkTone, string> = { default: "Paper", butter: "Butter", rose: "Rose", mist: "Mist", sage: "Sage" };

/** `tab` commits and asks for a fresh note 16px to the right; `blur` covers ⌘Enter, Escape, and clicking away. */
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
  readonly onTone: (id: string, tone: MarkTone) => void;
  /** Header press: drag to move, release in place to select. */
  readonly onHeadPointerDown: (id: string, e: ReactPointerEvent<HTMLDivElement>) => void;
}

function autoGrow(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/** Sticky note: card-anchored margin note or free-floating on the floor. Grows with its text; Tab spawns the next one. */
export const MarkNote = memo(function MarkNote({ mark, at, autoFocus = false, selected = false, onInput, onCommit, onResolve, onTone, onHeadPointerDown }: MarkNoteProps): ReactElement | null {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const text = mark.note?.text ?? "";
  const tone = mark.note?.tone ?? "default";

  useEffect(() => {
    if (autoFocus) textRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // Uncontrolled while focused so SSE refreshes never fight the cursor; external text lands once the human looks away.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    if (document.activeElement !== el && el.value !== text) el.value = text;
    autoGrow(el);
  }, [text]);

  if (!mark.note || mark.status === "resolved") return null;
  return (
    <div
      className="mark-note"
      style={{ transform: `translate3d(${at.x}px, ${at.y}px, 0)` }}
      data-mark-id={mark.id}
      data-tone={tone}
      data-free={mark.cardId === null || undefined}
      data-selected={selected || undefined}
      tabIndex={-1}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mark-note__inner">
        <div className="mark-note__head" data-note-handle="" onPointerDown={(e) => onHeadPointerDown(mark.id, e)}>
          <span className={`mark-dot mark-dot--${mark.status}`} title={STATUS_TEXT[mark.status]} aria-label={STATUS_TEXT[mark.status]} role="img" />
          <span className="mark-note__label">{mark.label}</span>
          {mark.element && (
            <span className="mark-note__element" title={mark.element.selector}>
              {elementBadge(mark.element.selector)}
            </span>
          )}
          <span className="mark-note__tones" role="radiogroup" aria-label="Note color">
            {MARK_TONES.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={tone === t}
                aria-label={`${TONE_LABELS[t]} note`}
                title={TONE_LABELS[t]}
                className="tone-swatch"
                data-tone={t}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onTone(mark.id, t)}
              />
            ))}
          </span>
          <button
            type="button"
            className="mark-note__resolve"
            title="Resolve mark"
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
            if (e.key === "Tab" && !e.shiftKey) {
              e.preventDefault();
              onCommit(mark.id, e.currentTarget.value, "tab");
              return;
            }
            if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      </div>
    </div>
  );
});
