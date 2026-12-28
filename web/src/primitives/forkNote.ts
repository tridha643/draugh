import { parseCardProps, type Control, type PropValues } from "../../../src/domain/card-props";
import { prefersReducedMotion } from "../engine/device";
import type { LiveZoom } from "../engine/liveZoom";
import type { InkPoint } from "../types";
import { strokePath } from "./inkStrokePath";
import { SVG_NS } from "./roughInkPaths";

const LINE_PX = 27;
const TEXT_TOP_PX = 20;
const BRUSH_PX = 13;
const ARROW_W_PX = 40;
const START_MS = 280;
const LIFT_MS = 50;
const HOLD_MS = 3200;
const FADE_MS = 240;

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

function svgChild(parent: SVGElement, tag: string, attrs: Readonly<Record<string, string | number>>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return parent.appendChild(el);
}

function revealAlongRoute(ink: SVGElement, route: string, id: string, timing: { readonly delay: number; readonly duration: number }): void {
  const svg = ink.ownerSVGElement;
  if (!svg) return;
  const mask = svgChild(svg, "mask", { id, maskUnits: "userSpaceOnUse", x: -20, y: -20, width: 900, height: 300 });
  const brush = svgChild(mask, "path", { d: route, pathLength: 1, fill: "none", stroke: "#fff", "stroke-width": BRUSH_PX, "stroke-linejoin": "round", "stroke-dasharray": "1 1" });
  ink.setAttribute("mask", `url(#${id})`);
  const drawing = brush.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { ...timing, easing: "cubic-bezier(0.45, 0.05, 0.55, 0.95)", fill: "both" });
  drawing.onfinish = () => ink.removeAttribute("mask");
}

function slantedZigzag(x: number, y: number, width: number): string {
  const strokes = Math.ceil(width / 7);
  const points = Array.from({ length: strokes * 2 + 3 }, (_, i) => {
    const isTop = i % 2 === 1;
    return `${(x - 6 + (i * width) / (strokes * 2) + (isTop ? 3 : -1)).toFixed(1)} ${y + (isTop ? -19 : 8)}`;
  });
  return `M${points.join("L")}`;
}

// why: strokePath varies the width by speed when every pressure is 0.5, which turns strokes this short into blobs.
const pen = (points: readonly (readonly [number, number])[]): InkPoint[] => points.map(([x, y]) => [x, y, 0.45]);
const SHAFT = pen([[0, 27], [4, 28], [8, 28.2], [12, 27.8], [16, 26.6], [19.5, 24.6], [22.4, 21.6], [24.4, 18], [25.6, 14], [26.2, 10], [26.4, 4.5]]);
const LEFT_BARB = pen([[26.4, 6.5], [24.6, 8.6], [22.6, 10.8], [20.4, 13], [18.2, 14.8]]);
const RIGHT_BARB = pen([[26.4, 6.5], [28.2, 8.8], [30, 11.2], [31.8, 13.8], [33.4, 16.2]]);
const ARROW: readonly (readonly [points: readonly InkPoint[], ms: number])[] = [[SHAFT, 150], [LEFT_BARB, 45], [RIGHT_BARB, 45]];

interface PenMove {
  readonly ink: SVGElement;
  readonly route: string;
  readonly ms: number;
}

function writeLines(svg: SVGElement, lines: readonly string[]): PenMove[] {
  const texts = lines.map((line, i) => {
    const y = TEXT_TOP_PX + LINE_PX * (i + 0.5);
    const ink = svgChild(svg, "text", { y }) as SVGTextElement;
    ink.textContent = line;
    return { ink, y, width: ink.getComputedTextLength(), letters: line.length };
  });
  const textWidth = Math.ceil(Math.max(...texts.map(({ width }) => width)));
  svg.setAttribute("width", String(textWidth + ARROW_W_PX));
  svg.setAttribute("height", String(TEXT_TOP_PX + LINE_PX * lines.length));

  const msPerLetter = Math.min(40, 850 / lines.join("").length);
  const writing = texts.map(({ ink, y, width, letters }) => {
    const x = textWidth - width;
    ink.setAttribute("x", String(x));
    return { ink, route: slantedZigzag(x, y, width), ms: msPerLetter * letters + LIFT_MS };
  });
  const arrow = svgChild(svg, "g", { transform: `translate(${textWidth + 6} 0)` });
  const pointing = ARROW.map(([points, ms]) => ({
    ink: svgChild(arrow, "path", { d: strokePath(points, 2.8) }),
    route: `M${points.map(([x, y]) => `${x} ${y}`).join("L")}`,
    ms,
  }));
  return [...writing, ...pointing];
}

export async function showForkNote(world: Element | null, zoom: LiveZoom, cardId: string, declaration: string, values: PropValues): Promise<void> {
  const lines = forkNoteLines(declaration, values);
  if (lines.length === 0) return;
  await document.fonts.load('20px "Shantell Sans Informal"', lines.join("")).catch(() => undefined);
  const card = world?.querySelector(`.card[data-card-id="${cardId}"]`);
  if (!card) return;

  const note = document.createElement("div");
  note.className = "fork-note";
  note.setAttribute("role", "status");
  const spoken = document.createElement("span");
  spoken.className = "visually-hidden";
  spoken.textContent = `Changed in the copy: ${lines.join(", ")}`;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  // why: the Board's own --z waits for the camera to stop, and forking often moves it.
  const keepSize = () => note.style.setProperty("--z", String(zoom.get()));
  keepSize();
  const stopKeepingSize = zoom.subscribe(keepSize);
  card.append(note);
  note.append(spoken, svg);

  const isStill = prefersReducedMotion();
  let delay = START_MS;
  for (const [i, { ink, route, ms }] of writeLines(svg, lines).entries()) {
    if (!isStill) revealAlongRoute(ink, route, `fork-note-${cardId}-${i}`, { delay, duration: ms });
    delay += ms;
  }
  const fade = note.animate([{ opacity: 1 }, { opacity: isStill ? 1 : 0 }], { delay: delay + HOLD_MS, duration: FADE_MS, easing: "ease-out" });
  fade.onfinish = () => {
    stopKeepingSize();
    note.remove();
  };
}
