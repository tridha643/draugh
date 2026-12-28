import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Mark, MarkElement } from "../types";
import type { Point } from "../../../src/domain/geo";
import { zoomShortcut } from "../engine/shortcuts";
import { isLocalNoteId, markRef, noteKey } from "../engine/notes";
import { noteKeyAction, type NoteCommitVia } from "../engine/noteEditing";
import { noteSizeOf, type NoteResizeEdge } from "../engine/notePlacement";
import type { NoteSendState } from "../engine/sentNotes";
import { MarkNoteHead } from "./MarkNoteHead";
import { MarkNoteReplies } from "./MarkNoteReplies";
import { MarkNoteResizeHandles } from "./MarkNoteResizeHandles";

const panPassesThrough = (e: ReactPointerEvent<HTMLElement>): boolean =>
  e.button === 1 || e.button === 2 || e.currentTarget.closest('.canvas[data-tool="hand"]') !== null;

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

const nativeSizing = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");
export function autoGrow(el: HTMLTextAreaElement): void {
  if (nativeSizing) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

const MAX_PROMPT_CHARS = 28;
function commentPrompt({ textSnippet, tag }: MarkElement): string {
  if (!textSnippet) return `Comment on <${tag}>`;
  const text = textSnippet.length > MAX_PROMPT_CHARS ? `${textSnippet.slice(0, MAX_PROMPT_CHARS - 1).trimEnd()}…` : textSnippet;
  return `Comment on “${text}”`;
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
  const w = mark.replies ? noteSizeOf(mark).w : mark.note?.w;
  const h = mark.note?.h;
  const key = noteKey(mark);
  const touchedRef = useRef(false);
  const typedRef = useRef(false);
  const endedRef = useRef(false);
  const [blank, setBlank] = useState(() => text.trim() === "");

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
    typedRef.current = false;
    onCommit(mark.id, el.value, via, touchedRef.current);
    if (via !== "tab") el.blur();
  };

  const human = mark.authorKind !== "agent";

  if (!mark.note || mark.status === "resolved") return null;
  return (
    <div
      className="mark-note"
      style={{ transform: `translate(${at.x}px, ${at.y}px)`, width: w, minHeight: mark.replies ? undefined : h }}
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
        <MarkNoteHead
          mark={mark}
          sendState={sendState}
          unsendable={blank && isLocalNoteId(mark.id)}
          onResolve={onResolve}
          onCopyForAgent={onCopyForAgent}
          onSend={onSend}
          onPointerDown={onHeadPointerDown}
        />
        <textarea
          ref={textRef}
          className="mark-note__text"
          rows={1}
          defaultValue={text}
          placeholder={mark.element ? commentPrompt(mark.element) : "write a note…"}
          aria-label={`${mark.label} note`}
          spellCheck={false}
          onInput={(e) => {
            touchedRef.current = true;
            typedRef.current = true;
            endedRef.current = false;
            autoGrow(e.currentTarget);
            setBlank(e.currentTarget.value.trim() === "");
            onInput(mark.id, e.currentTarget.value);
          }}
          onFocus={() => {
            endedRef.current = false;
            typedRef.current = false;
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
            const action = noteKeyAction({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing, typed: typedRef.current });
            if (!action) return;
            e.preventDefault();
            endEdit(e.currentTarget, action);
          }}
        />
        {mark.replies && <MarkNoteReplies label={mark.label} status={mark.status} replies={mark.replies} />}
      </div>
      <MarkNoteResizeHandles id={mark.id} isWidthOnly={mark.replies !== undefined} onPointerDown={onResizePointerDown} />
    </div>
  );
}, markNotePropsEqual);
