import type { Tool } from "../types";
import type { IconName } from "./iconPaths";
import { MORE_SHAPES, SHAPE_LABELS } from "./moreShapes";

export type PinId = Exclude<Tool, "select"> | "image" | "embed" | "text-to-diagram" | "mermaid" | "wireframe" | "moodboard" | "float" | "tidy-tree" | "import-tldr" | "export-tldr";

export type OverflowAction = "image" | "frame" | "embed" | "autoshape" | "laser" | "bucket" | "lasso" | "text-to-diagram" | "mermaid" | "wireframe" | "moodboard" | "float" | "tidy-tree" | "import-tldr" | "export-tldr";

export interface PinSpec {
  readonly id: PinId;
  readonly icon: IconName;
  readonly label: string;
  readonly key?: string;
  readonly tool?: Exclude<Tool, "select">;
}

export const CORE_PINS: readonly PinSpec[] = [
  { id: "pen", icon: "pen", label: "Pen", key: "P", tool: "pen" },
  { id: "arrow", icon: "arrow", label: "Arrow", key: "A", tool: "arrow" },
  { id: "note", icon: "note", label: "Note", key: "N", tool: "note" },
];

export const TOOL_PINS: readonly PinSpec[] = [
  { id: "hand", icon: "hand", label: "Hand", key: "H", tool: "hand" },
  { id: "rect", icon: "rect", label: "Rectangle", key: "R", tool: "rect" },
  { id: "diamond", icon: "diamond", label: "Diamond", key: "D", tool: "diamond" },
  { id: "oval", icon: "oval", label: "Oval", key: "O", tool: "oval" },
  { id: "line", icon: "line", label: "Line", key: "L", tool: "line" },
  { id: "text", icon: "text", label: "Text", key: "T", tool: "text" },
  { id: "highlighter", icon: "highlighter", label: "Highlighter", key: "M", tool: "highlighter" },
  { id: "erase", icon: "erase", label: "Erase", key: "E", tool: "erase" },
  { id: "frame", icon: "frame", label: "Frame", key: "F", tool: "frame" },
  { id: "autoshape", icon: "autoshape", label: "Draw to shape", key: "⇧X", tool: "autoshape" },
  { id: "laser", icon: "laser", label: "Laser", key: "K", tool: "laser" },
  { id: "bucket", icon: "bucket", label: "Bucket fill", key: "B", tool: "bucket" },
  { id: "lasso", icon: "lasso", label: "Lasso", tool: "lasso" },
];

export const SHAPE_PINS: readonly PinSpec[] = MORE_SHAPES.map((id) => ({ id, icon: id, label: SHAPE_LABELS[id], tool: id }));

export const INSERT_PINS: readonly PinSpec[] = [
  { id: "image", icon: "image", label: "Insert image", key: "9" },
  { id: "embed", icon: "embed", label: "Web embed" },
  { id: "tidy-tree", icon: "tree", label: "Tidy tree", key: "⇧L" },
];

export const GENERATE_PINS: readonly PinSpec[] = [
  { id: "text-to-diagram", icon: "diagram", label: "Text to diagram" },
  { id: "mermaid", icon: "mermaid", label: "Mermaid" },
  { id: "moodboard", icon: "moodboard", label: "Moodboard" },
  { id: "wireframe", icon: "wireframe", label: "Wireframe to code" },
];

export const FILE_PINS: readonly PinSpec[] = [
  { id: "float", icon: "float", label: "Float canvas" },
  { id: "import-tldr", icon: "upload", label: "Import .tldr" },
  { id: "export-tldr", icon: "download", label: "Export .tldr" },
];

export const ALL_PINS: readonly PinSpec[] = [...CORE_PINS, ...TOOL_PINS, ...SHAPE_PINS, ...INSERT_PINS, ...GENERATE_PINS, ...FILE_PINS];
export const PIN_IDS: ReadonlySet<string> = new Set(ALL_PINS.map((p) => p.id));

export const DOCK_PINS_KEY = "desk.dock.pins";
export const DEFAULT_PINS: readonly PinId[] = ["pen", "arrow", "note"];
export const MAX_PINS = 10;

const isPinList = (v: unknown, valid: ReadonlySet<string>): v is PinId[] =>
  Array.isArray(v) && v.every((id) => typeof id === "string" && valid.has(id));

export function parsePins(raw: string | null, valid: ReadonlySet<string>): PinId[] {
  if (raw === null) return [...DEFAULT_PINS];
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPinList(parsed, valid) ? [...new Set(parsed)].slice(0, MAX_PINS) : [...DEFAULT_PINS];
  } catch {
    return [...DEFAULT_PINS];
  }
}

export function togglePin(pins: readonly PinId[], id: PinId): PinId[] {
  if (pins.includes(id)) return pins.filter((p) => p !== id);
  return pins.length >= MAX_PINS ? [...pins] : [...pins, id];
}

export const isCustomized = (pins: readonly PinId[]): boolean =>
  pins.length !== DEFAULT_PINS.length || pins.some((p, i) => p !== DEFAULT_PINS[i]);

type PinStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadPins(storage: PinStorage | null, valid: ReadonlySet<string>): PinId[] {
  try {
    return parsePins(storage?.getItem(DOCK_PINS_KEY) ?? null, valid);
  } catch {
    return [...DEFAULT_PINS];
  }
}

export function savePins(storage: PinStorage | null, pins: readonly PinId[]): void {
  try {
    if (isCustomized(pins)) storage?.setItem(DOCK_PINS_KEY, JSON.stringify(pins));
    else storage?.removeItem(DOCK_PINS_KEY);
  } catch {}
}
