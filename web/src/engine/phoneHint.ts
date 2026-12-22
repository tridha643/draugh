import type { Tool } from "../types";

const HOLD_FOR_SHAPES = "Drag to draw · hold the button for more shapes";
const HOLD_FOR_LINES = "Drag to draw · hold the button for arrow or line";
const PHONE_HINTS: Partial<Record<Tool, string>> = {
  rect: HOLD_FOR_SHAPES,
  diamond: HOLD_FOR_SHAPES,
  oval: HOLD_FOR_SHAPES,
  arrow: HOLD_FOR_LINES,
  line: HOLD_FOR_LINES,
  highlighter: "Drag to highlight · tap Select to finish",
};
const NEEDS_KEYBOARD = /\b(?:Esc|Alt|Shift)\b/;

export function phoneHint(tool: Tool, hint: string | null): string | null {
  const parts = (PHONE_HINTS[tool] ?? hint ?? "").split(" · ").filter((part) => !NEEDS_KEYBOARD.test(part));
  return parts.join(" · ") || null;
}
