import { memo, useRef, type ReactElement } from "react";
import { MARK_TONES, type MarkTone } from "../../../src/domain/board-values";
import { useOriginToward } from "./motion";

const TONE_LABELS: Record<MarkTone, string> = { default: "Paper", butter: "Butter", rose: "Rose", mist: "Mist", sage: "Sage" };

/** The five sticky-note paper tones as one radio group. */
export function NoteToneGroup({ value, onPick }: { readonly value: MarkTone | undefined; readonly onPick: (tone: MarkTone) => void }): ReactElement {
  return (
    <div className="note-tones" role="radiogroup" aria-label="Note color">
      {MARK_TONES.map((t) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={value === t}
          aria-label={`${TONE_LABELS[t]} note`}
          title={TONE_LABELS[t]}
          className="tone-swatch"
          data-tone={t}
          // Keeps the caret in a note being edited, so its tone changes without ending the edit.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(t)}
        />
      ))}
    </div>
  );
}

/** Note tool armed: a calm glass sub-bar above the dock picks the paper tone new sticky notes use. */
export const NoteToneBar = memo(function NoteToneBar({ tone, onTone }: { readonly tone: MarkTone; readonly onTone: (tone: MarkTone) => void }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useOriginToward(ref, '[data-dock-tool="note"]', true);
  return (
    <div ref={ref} className="note-tone-bar" data-note-tone-bar="" role="toolbar" aria-label="Sticky note color">
      <NoteToneGroup value={tone} onPick={onTone} />
    </div>
  );
});
