import type { Tool } from "../types";
import { SHAPES } from "./toolGroups";

const HOLD_FOR_SHAPES = "Drag to draw · hold the button for more shapes";
const HOLD_FOR_LINES = "Drag to draw · hold the button for arrow or line";
const PHONE_HINTS: Partial<Record<Tool, string>> = {
  arrow: HOLD_FOR_LINES,
  line: HOLD_FOR_LINES,
  highlighter: "Drag to highlight · tap Select to finish",
};
const NEEDS_KEYBOARD = /\b(?:Esc|Alt|Shift)\b/;

export function phoneHint(tool: Tool, hint: string | null): string | null {
  const parts = (SHAPES.includes(tool) ? HOLD_FOR_SHAPES : (PHONE_HINTS[tool] ?? hint ?? "")).replace("Click", "Tap").replace("Esc to cancel", "tap away to cancel").split(" · ").filter((part) => !NEEDS_KEYBOARD.test(part));
  return parts.join(" · ") || null;
}
