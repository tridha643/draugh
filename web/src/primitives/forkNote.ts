import { parseCardProps, type Control, type PropValues } from "../../../src/domain/card-props";
import type { LiveZoom } from "../engine/liveZoom";
import { cardElement, writePenNote } from "./penNote";

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

function say(value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return String(value);
}

function changeLine({ key, label, type }: Control, before: PropValues, after: PropValues): string {
  const swap = `${label}: ${say(before[key])} → ${say(after[key])}`;
  const showsBefore = (type === "range" || type === "select") && swap.length <= 32;
  return showsBefore ? swap : `${cut(label, 18)}: ${cut(say(after[key]), 16)}`;
}

export function forkNoteLines(declaration: string, values: PropValues): string[] {
  const spec = parseCardProps(declaration);
  if (!spec) return [];
  const lines = spec.controls.filter(({ key }) => values[key] !== spec.values[key]).map((control) => changeLine(control, spec.values, values));
  return lines.length > 2 ? [...lines.slice(0, 2), `+${lines.length - 2} more`] : lines;
}

export async function showForkNote(world: Element | null, zoom: LiveZoom, cardId: string, declaration: string, values: PropValues): Promise<void> {
  const lines = forkNoteLines(declaration, values);
  const card = lines.length > 0 && (await cardElement(world, cardId));
  if (card) await writePenNote(card, zoom, { lines, spoken: `Changed in the copy: ${lines.join(", ")}` });
}
