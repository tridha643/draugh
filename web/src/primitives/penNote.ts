import { prefersReducedMotion } from "../engine/device";
import type { AnchorRect } from "../engine/elementCaps";
import type { LiveZoom } from "../engine/liveZoom";
import type { InkPoint } from "../types";
import { strokePath } from "./inkStrokePath";
import { SVG_NS } from "./roughInkPaths";

const LINE_PX = 27;
const TEXT_TOP_PX = 20;
const BRUSH_PX = 13;
export const ARROW_W_PX = 40;
const START_MS = 280;
const LIFT_MS = 50;
const RING_MS = 420;
const FADE_MS = 240;

export interface PenNote {
  readonly lines: readonly string[];
  readonly spoken: string;
  readonly circled?: AnchorRect | null;
}

export const penNoteHeight = (lineCount: number): number => TEXT_TOP_PX + LINE_PX * lineCount;

const FRAMES_TO_WAIT = 120;

// why: a new Card can reach the page some frames after the server has saved it.
export async function cardElement(world: Element | null, cardId: string): Promise<Element | null> {
  for (let frame = 0; world?.isConnected && frame < FRAMES_TO_WAIT; frame++) {
    const card = world.querySelector(`.card[data-card-id="${cardId}"]`);
    if (card) return card;
    await new Promise(requestAnimationFrame);
  }
  return null;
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

function slantedZigzag(y: number, width: number): string {
  const strokes = Math.ceil(width / 7);
  const points = Array.from({ length: strokes * 2 + 3 }, (_, i) => {
    const isTop = i % 2 === 1;
    return `${(-6 + (i * width) / (strokes * 2) + (isTop ? 3 : -1)).toFixed(1)} ${y + (isTop ? -19 : 8)}`;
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
  const firstWidth = texts[0]?.width ?? 0;
  svg.setAttribute("width", String(Math.ceil(Math.max(firstWidth + ARROW_W_PX, ...texts.map(({ width }) => width)))));
  svg.setAttribute("height", String(penNoteHeight(lines.length)));

  const msPerLetter = Math.min(40, Math.max(18, 850 / lines.join("").length));
  const writing = texts.map(({ ink, y, width, letters }) => ({ ink, route: slantedZigzag(y, width), ms: msPerLetter * letters + LIFT_MS }));
  const arrow = svgChild(svg, "g", { transform: `translate(${firstWidth + 6} 0)` });
  const pointing = ARROW.map(([points, ms]) => ({
    ink: svgChild(arrow, "path", { d: strokePath(points, 2.8) }),
    route: `M${points.map(([x, y]) => `${x} ${y}`).join("L")}`,
    ms,
  }));
  return [...writing, ...pointing];
}

const RING_STEPS = 48;

function ringPath({ x, y, w, h }: AnchorRect): string {
  const squircle = (value: number) => Math.sign(value) * Math.sqrt(Math.abs(value));
  const points = Array.from({ length: RING_STEPS + 1 }, (_, i) => {
    const turn = i / RING_STEPS;
    const angle = -2 + turn * 6.7;
    const drift = 1.04 + turn * 0.08;
    const px = x + w / 2 + squircle(Math.cos(angle)) * (w / 2 + 4) * drift;
    const py = y + h / 2 + squircle(Math.sin(angle)) * (h / 2 + 4) * drift;
    return `${px.toFixed(1)} ${py.toFixed(1)}`;
  });
  return `M${points.join("L")}`;
}

function drawRing(card: Element, circled: AnchorRect, isStill: boolean): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "pen-ring");
  svg.setAttribute("aria-hidden", "true");
  card.append(svg);
  // why: the gap is longer than the path, or the round cap leaves a dot before the pen lands.
  const path = svgChild(svg, "path", { d: ringPath(circled), pathLength: 1, "stroke-dasharray": "1 1.2" });
  if (!isStill) path.animate([{ strokeDashoffset: 1.05 }, { strokeDashoffset: 0 }], { delay: START_MS, duration: RING_MS, easing: "ease-in-out", fill: "both" });
  return svg;
}

export async function writePenNote(card: Element, zoom: LiveZoom, { lines, spoken, circled }: PenNote): Promise<void> {
  const letters = lines.join("");
  await document.fonts.load('20px "Shantell Sans Informal"', letters).catch(() => undefined);
  for (const old of card.parentElement?.querySelectorAll(".pen-note, .pen-ring") ?? []) old.remove();
  const isStill = prefersReducedMotion();
  const ring = circled ? drawRing(card, circled, isStill) : null;

  const note = document.createElement("div");
  note.className = "pen-note";
  note.setAttribute("role", "status");
  const said = document.createElement("span");
  said.className = "visually-hidden";
  said.textContent = spoken;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  const parts = ring ? [note, ring] : [note];
  // why: the Board's own --z waits for the camera to stop, and a note often starts while it moves.
  const keepSize = () => {
    for (const part of parts) part.style.setProperty("--z", String(zoom.get()));
  };
  keepSize();
  const stopKeepingSize = zoom.subscribe(keepSize);
  card.append(note);
  note.append(said, svg);

  let delay = START_MS + (ring ? RING_MS : 0);
  for (const [i, { ink, route, ms }] of writeLines(svg, lines).entries()) {
    if (!isStill) revealAlongRoute(ink, route, `pen-note-${card.getAttribute("data-card-id")}-${i}`, { delay, duration: ms });
    delay += ms;
  }
  const holdMs = 2400 + 40 * letters.length;
  const fades = parts.map((part) => part.animate([{ opacity: 1 }, { opacity: isStill ? 1 : 0 }], { delay: delay + holdMs, duration: FADE_MS, easing: "ease-out" }).finished);
  await Promise.all(fades).catch(() => undefined);
  stopKeepingSize();
  for (const part of parts) part.remove();
}
