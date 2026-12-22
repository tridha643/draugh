import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactElement } from "react";
import { clampTextSize } from "../engine/riggingGeometry";
import { TEXT_PX, type TextDraft } from "../hooks/canvasHelpers";

interface TextDraftInputProps {
  readonly at: TextDraft;
  readonly z: number;
  readonly onDone: (text: string | null) => void;
}

const nativeSizing = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

/** Auto-grows the textarea to its content in both directions. */
function growTextarea(element: HTMLTextAreaElement): void {
  element.style.height = "auto";
  element.style.width = "auto";
  const { scrollHeight, scrollWidth } = element;
  element.style.height = `${scrollHeight}px`;
  element.style.width = `${scrollWidth + 2}px`;
}

/**
 * Canvas text input. Enter or ⌘Enter commits, Shift+Enter adds a line, Escape cancels. The press that
 * opened it is still in flight when it mounts, so a two-frame guard re-focuses on any blur that lands
 * before then: pointerup never closes a fresh draft.
 */
export function TextDraftInput({ at, z, onDone }: TextDraftInputProps): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const readyRef = useRef(false);
  const doneRef = useRef(false);

  const finish = (text: string | null): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(text);
  };

  useLayoutEffect(() => {
    if (!nativeSizing && textareaRef.current) growTextarea(textareaRef.current);
  }, []);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        readyRef.current = true;
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, []);

  return (
    <textarea
      ref={textareaRef}
      className="ink-text-draft"
      data-font={at.fontFamily ?? "excalidraw"}
      style={
        {
          transform: `translate3d(${at.x}px, ${at.y}px, 0)`,
          fontSize: at.size ?? clampTextSize(TEXT_PX / z),
          "--z": z,
        } as CSSProperties
      }
      defaultValue={at.text ?? ""}
      placeholder="Type…"
      rows={1}
      spellCheck={false}
      aria-label="Canvas text"
      onPointerDown={(event) => event.stopPropagation()}
      onInput={nativeSizing ? undefined : (event) => growTextarea(event.currentTarget)}
      onBlur={(event) => {
        const element = event.currentTarget;
        if (readyRef.current) {
          finish(element.value);
          return;
        }
        requestAnimationFrame(() => element.focus({ preventScroll: true }));
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          finish(null);
        } else if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          finish(event.currentTarget.value);
        }
      }}
    />
  );
}
