import type { Tool } from "../types";
import type { IconName } from "../engine/iconPaths";
import { ALL_PINS, CORE_PINS, type PinId, type PinSpec } from "../engine/dockPins";

export interface DockToolSpec {
  readonly tool: Tool;
  readonly icon: IconName;
  readonly label: string;
  readonly key: string;
}

export const SELECT_SPEC: DockToolSpec = { tool: "select", icon: "select", label: "Select", key: "V" };
export const dockToolOf = (pin: PinSpec): DockToolSpec | null => (pin.tool ? { tool: pin.tool, icon: pin.icon, label: pin.label, key: pin.key ?? "" } : null);
export const TOOL_SPECS: readonly DockToolSpec[] = [SELECT_SPEC, ...ALL_PINS.flatMap((p) => dockToolOf(p) ?? [])];
export const CORE_TOOLS: readonly DockToolSpec[] = [SELECT_SPEC, ...CORE_PINS.flatMap((p) => dockToolOf(p) ?? [])];
export const CORE_IDS: ReadonlySet<string> = new Set(CORE_PINS.map((p) => p.id));

const NUMBER_TOOL_KEYS: readonly (readonly [string, Tool])[] = [
  ["1", "select"],
  ["2", "rect"],
  ["3", "diamond"],
  ["4", "oval"],
  ["5", "arrow"],
  ["6", "line"],
  ["7", "pen"],
  ["8", "text"],
  ["0", "erase"],
];

export const TOOL_KEYS: ReadonlyMap<string, Tool> = new Map([
  ...TOOL_SPECS.filter((t) => t.key.length === 1).map((t) => [t.key.toLowerCase(), t.tool] as const),
  ...NUMBER_TOOL_KEYS,
]);

export const PIN_BY_ID: ReadonlyMap<PinId, PinSpec> = new Map(ALL_PINS.map((p) => [p.id, p]));
