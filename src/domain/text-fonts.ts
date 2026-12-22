/** Wire values shared by the canvas schema and the browser. Omitted fonts use Excalifont. */
export const TEXT_FONT_FAMILIES = ["excalidraw", "sans", "mono", "tldraw", "serif"] as const;
/** @public Imported by web/src/types.ts (web/** is excluded from Fallow's graph). */
export type TextFontFamily = (typeof TEXT_FONT_FAMILIES)[number];

/** Approximate glyph widths in em. Selection and bound arrows must agree even before fonts load. */
export const TEXT_ADVANCE = {
  excalidraw: 0.5,
  sans: 0.5,
  mono: 0.6,
  serif: 0.54,
  tldraw: 0.55,
} as const satisfies Record<TextFontFamily, number>;

/** Keep the string offsets stable so a formatted run can span a line break. */
export const wrapLabel = (text: string, width: number): string => {
  const columns = Math.max(8, Math.floor(width / 14));
  return text
    .split("\n")
    .map((line) => {
      let used = 0;
      return line
        .split(" ")
        .map((word, index) => {
          const wrap = Boolean(used) && used + word.length + 1 > columns;
          const separator = wrap ? "\n" : index === 0 ? "" : " ";
          used = wrap ? word.length : used + separator.length + word.length;
          return separator + word;
        })
        .join("");
    })
    .join("\n");
};

interface LabelBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly label?: string;
  readonly autoSize?: boolean;
}

/** Opt-in growth preserves the fixed top edge, even for boxes drawn bottom to top. */
export function growLabel<T extends LabelBox>(box: T): T {
  if (!box.autoSize || !box.label) return box;
  const lines = wrapLabel(box.label, Math.abs(box.x2 - box.x1)).split("\n").length;
  const bottom = Math.min(box.y1, box.y2) + lines * 27 + 24;
  if (bottom <= Math.max(box.y1, box.y2)) return box;
  return box.y1 > box.y2 ? { ...box, y1: bottom } : { ...box, y2: bottom };
}
