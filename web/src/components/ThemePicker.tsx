import type { ReactElement } from "react";
import { PALETTES, type Palette } from "../../../src/domain/board-values";
import { PALETTE_LABELS } from "../engine/paletteLabels";

export interface ThemePickerProps {
  readonly palette: Palette;
  readonly onPalette: (palette: Palette) => void;
}

export function ThemePicker({ palette, onPalette }: ThemePickerProps): ReactElement {
  return (
    <div className="theme-picker" role="radiogroup" aria-label="Theme">
      {PALETTES.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={palette === p}
          className="theme-picker__option"
          title={PALETTE_LABELS[p]}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onPalette(p)}
        >
          <span className={`palette-dot palette-dot--${p}`} />
          <span className="theme-picker__label">{PALETTE_LABELS[p]}</span>
        </button>
      ))}
    </div>
  );
}
