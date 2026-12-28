import { COMMENT_HINT, ENGAGED_HINT, INSPECT_HINT, RESIZE_HINT, RIG_HINTS, TOOL_HINTS } from "./hooks/toolHints";
import type { useCanvasGestures } from "./hooks/useCanvasGestures";
import type { Tool } from "./types";

export function resolveDockHint(
  inspectId: string | null,
  commenting: boolean,
  engaged: string | null,
  rigActive: ReturnType<typeof useCanvasGestures>["rigActive"],
  tool: Tool,
): string | null {
  if (inspectId !== null) return commenting ? COMMENT_HINT : INSPECT_HINT;
  if (engaged !== null) return ENGAGED_HINT;
  if (rigActive?.startsWith("waypoint-")) return "Alt-drag to add a point · Double-click to remove";
  if (rigActive !== null) return RIG_HINTS[rigActive] ?? RESIZE_HINT;
  return TOOL_HINTS[tool] ?? null;
}
