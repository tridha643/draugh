import type { Tool } from "../types";
import type { PinId, PinSpec } from "./dockPins";
import { MORE_SHAPES } from "./moreShapes";

export const SHAPES: readonly Tool[] = ["rect", "diamond", "oval", ...MORE_SHAPES];
const LINES: readonly Tool[] = ["arrow", "line"];
export const GROUPED_TOOLS: ReadonlySet<PinId | Tool> = new Set([...SHAPES, ...LINES]);

export interface GroupMemory {
  readonly shape: Tool;
  readonly line: Tool;
}

export const FIRST_GROUP_TOOLS: GroupMemory = { shape: "rect", line: "arrow" };

export function rememberGroupTool(memory: GroupMemory, tool: Tool): GroupMemory {
  if (SHAPES.includes(tool) && memory.shape !== tool) return { ...memory, shape: tool };
  if (LINES.includes(tool) && memory.line !== tool) return { ...memory, line: tool };
  return memory;
}

export const phoneRow = ({ shape, line }: GroupMemory): readonly Tool[] => ["select", "pen", shape, line, "note"];

export const phoneExtras = (pins: readonly PinSpec[]): readonly PinSpec[] => pins.filter((pin) => !GROUPED_TOOLS.has(pin.id));
