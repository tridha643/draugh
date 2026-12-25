import type { LineRange, Mark, MarkElement } from "../types";
import { markRef } from "./notes";
import type { PropView } from "./propView";

export function agentBadge(author: string | undefined): string {
  return author?.split("@")[0] || "agent";
}

export function lineRangeLabel({ start, end }: LineRange): string {
  return start === end ? `L${start}` : `L${start}–L${end}`;
}

export function elementBadge(selector: string): string {
  const last = selector.split(">").at(-1)?.trim() ?? selector;
  return `<${last.replace(/:nth-of-type\(\d+\)/g, "").replace(/\\(.)/g, "$1")}>`;
}

export function propsPasteLine({ rev, props }: PropView): string | null {
  return Object.keys(props).length ? `Visible props at v${rev}: ${JSON.stringify(props)}` : null;
}

export function elementPasteLines({ selector, textSnippet, view }: MarkElement, cardRev: number | undefined): string[] {
  const lines = [`Element: ${selector}${textSnippet ? ` — “${textSnippet}”` : ""}`];
  if (!view) return lines;
  const { rev, component } = view;
  lines.push(`Picked at v${rev}${cardRev !== undefined && cardRev !== rev ? `, now v${cardRev}` : ""}`);
  if (component) lines.push(`Instance of component ${component.id} v${component.rev}`);
  const props = propsPasteLine(view);
  if (props) lines.push(props);
  return lines;
}

export function agentPasteBlock(mark: Pick<Mark, "id" | "cardId" | "targetRef" | "note" | "element">, cardTitle: string | null, cardRev?: number): string {
  const ref = markRef(mark);
  const target = ref ? `Target: ${ref.kind} ${ref.id}` : "Target: free-floating note";
  const where = mark.cardId === null ? target : `Card: ${cardTitle ?? mark.cardId} (card id: ${mark.cardId})`;
  return [
    `Draugh mark ${mark.id}`,
    where,
    ...(mark.element ? elementPasteLines(mark.element, cardRev) : []),
    `Note:\n${(mark.note?.text ?? "").trim()}`,
  ].join("\n");
}
