import type { CSSProperties, ReactElement } from "react";
import type { ArrowStyle } from "../types";
import type { TextFontFamily } from "../../../src/domain/text-fonts";
import type { LineRouting } from "../../../src/domain/board-values";
import { TOOLBAR_GLYPHS, ToolbarButton, ToolbarGlyph } from "./ToolbarButton";

export interface InkColorOption {
  readonly label: string;
  readonly value: string;
}

export const INK_COLORS: readonly InkColorOption[] = [
  { label: "Crimson", value: "#f43f5e" },
  { label: "Cobalt", value: "#2f3cff" },
  { label: "Ink", value: "currentColor" },
  { label: "Soft", value: "#adb0d0" },
  { label: "Amber", value: "#f59e0b" },
];

const TEXT_FONTS: readonly { readonly label: string; readonly value: TextFontFamily }[] = [
  { label: "Excalifont", value: "excalidraw" },
  { label: "Sans", value: "sans" },
  { label: "Mono", value: "mono" },
  { label: "Shantell Sans Informal", value: "tldraw" },
  { label: "IBM Plex Serif", value: "serif" },
];

const ARROW_STYLES: readonly [ArrowStyle, string, string][] = [
  ["smooth", "Clean", TOOLBAR_GLYPHS.styleClean],
  ["sketchy", "Sketchy", TOOLBAR_GLYPHS.styleSketchy],
  ["dashed", "Dashed", "M3 10 h2.5 M8.75 10 h2.5 M14.5 10 H17"],
  ["dotted", "Dotted", "M3 10h.2 M6.5 10h.2 M10 10h.2 M13.5 10h.2 M17 10h.2"],
  ["flow", "Flow", "M2 10h2 M7 10h2 M12 10h6 M14 6l4 4-4 4"],
  ["none", "No outline", "M3 17L17 3"],
];

const ROUTINGS: readonly [LineRouting, string, string][] = [
  ["straight", "Straight", TOOLBAR_GLYPHS.routeStraight],
  ["curved", "Curved", TOOLBAR_GLYPHS.routeCurved],
  ["elbow", "Elbow", TOOLBAR_GLYPHS.routeElbow],
];

export function StyleGroup({ value, onPick, allowNone, allowFlow }: { readonly allowNone?: boolean; readonly allowFlow?: boolean; readonly value: ArrowStyle | undefined; readonly onPick: (s: ArrowStyle) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Stroke style">
      {ARROW_STYLES.filter(([style]) => (allowNone || style !== "none") && (allowFlow || style !== "flow")).map(([st, label, d]) => (
        <ToolbarButton key={st} label={label} pressed={value === st} onClick={() => onPick(st)}>
          <ToolbarGlyph d={d} />
        </ToolbarButton>
      ))}
    </div>
  );
}

export function RoutingGroup({ value, onPick }: { readonly value: LineRouting | undefined; readonly onPick: (r: LineRouting) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Line routing">
      {ROUTINGS.map(([r, label, d]) => (
        <ToolbarButton key={r} label={label} pressed={value === r} onClick={() => onPick(r)}>
          <ToolbarGlyph d={d} />
        </ToolbarButton>
      ))}
    </div>
  );
}

export function FontGroup({ value, onPick }: { readonly value: TextFontFamily | undefined; readonly onPick: (font: TextFontFamily) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Font family">
      {TEXT_FONTS.map((f) => (
        <ToolbarButton key={f.value} label={`${f.label} font`} pressed={value === f.value} onClick={() => onPick(f.value)}>
          <span className="rig-tb__font" data-font={f.value} aria-hidden="true">
            Aa
          </span>
        </ToolbarButton>
      ))}
    </div>
  );
}

export function ColorGroup({ value, onPick }: { readonly value: string | undefined; readonly onPick: (color: string) => void }): ReactElement {
  return (
    <div className="rig-tb__group" role="group" aria-label="Stroke color">
      {INK_COLORS.map((c) => (
        <ToolbarButton key={c.label} variant="dot" label={`${c.label} stroke`} tipText={c.label} pressed={value === c.value} onClick={() => onPick(c.value)}>
          <span className="rig-tb__dot" style={{ "--dot": c.value === "currentColor" ? "var(--ink)" : c.value } as CSSProperties} />
        </ToolbarButton>
      ))}
    </div>
  );
}
