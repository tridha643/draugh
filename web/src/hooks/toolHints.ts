import type { RigHandle } from "../engine/rigHandles";
import type { Tool } from "../types";

export const ENGAGED_HINT = "Interacting with the card · Esc to exit";
export const INSPECT_HINT = "Pick an element · Esc to cancel";
export const COMMENT_HINT = "Click an element to comment on · Esc to cancel";
export const RESIZE_HINT = "Shift ratio · Alt center";
export const RIG_HINTS: Partial<Record<RigHandle, string>> = {
  rotate: "Shift snaps 15°",
  start: "Shift snaps 15°",
  end: "Shift snaps 15°",
  mid: "Alt-drag to add a point · Double-click to straighten",
  s: "Drag to resize · Double-click to fit content",
  n: "Drag to resize · Double-click to fit content",
};

export const TOOL_HINTS: Partial<Record<Tool, string>> = {
  arrow: "Drag card → card to connect · ends snap to ports",
  line: "Ends snap to ports · Alt-drag a handle to add a point",
  autoshape: "Sketch any shape — snaps on release",
  frame: "Drag to frame a region",
  highlighter: "Drag to highlight · Esc to finish",
  laser: "Hold and sweep to point",
  lasso: "Loop around items to select",
  bucket: "Click a closed shape to fill",
};
