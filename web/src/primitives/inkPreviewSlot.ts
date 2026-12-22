import { textLayout, paintText } from "./InkText";
import { inkPathOrigin, localizeInkShape } from "../engine/inkPathCache";
import type { InkShape } from "../types";
import { inkColorOf, inkRotateTransform, translateTransform } from "./InkShapeView";
import { freehandPath, HIGHLIGHT_OPACITY } from "./inkStrokePath";
import { type RoughPath, ROUGH_STYLE, SVG_NS, INK_COLOR, type RoughShape, computeRoughPaths, roughStrokeWidth } from "./roughInkPaths";

export function paintFreehand(el: SVGPathElement, shape: Extract<InkShape, { kind: "stroke" }>): void {
  const d = freehandPath(shape);
  if (d) el.setAttribute("d", d);
  else el.removeAttribute("d");
  if (shape.highlighter) el.setAttribute("opacity", String(HIGHLIGHT_OPACITY));
  else el.removeAttribute("opacity");
}

export interface PreviewSlot {
  readonly outer: SVGGElement;
  readonly inner: SVGGElement;
  readonly pathGroup: SVGGElement;
  readonly paths: SVGPathElement[];
  text: SVGTextElement | null;
}

export function setTransformAttr(el: SVGElement, transform: string | undefined): void {
  if (transform) el.setAttribute("transform", transform);
  else el.removeAttribute("transform");
}

export function paintRoughPath(el: SVGPathElement, spec: RoughPath, strokeWidth: number): void {
  const s = ROUGH_STYLE[spec.kind];
  el.style.display = "";
  el.setAttribute("d", spec.d);
  el.setAttribute("stroke-linecap", "round");
  el.setAttribute("stroke-linejoin", "round");
  el.setAttribute("fill", s.fill);
  el.setAttribute("stroke", s.stroke);
  el.setAttribute("stroke-width", spec.kind === "stroke" || spec.kind === "detail" ? String(strokeWidth) : s.width);
  el.setAttribute("opacity", s.opacity);
  if (spec.dash === undefined) el.removeAttribute("stroke-dasharray");
  else el.setAttribute("stroke-dasharray", String(spec.dash));
  if (spec.dashOffset === undefined) el.removeAttribute("stroke-dashoffset");
  else el.setAttribute("stroke-dashoffset", String(spec.dashOffset));
}

export function hidePooledPaths(pool: readonly SVGPathElement[], start: number): void {
  for (let i = start; i < pool.length; i++) {
    const p = pool[i];
    if (p && p.style.display !== "none") p.style.display = "none";
  }
}

function previewPathAt(slot: PreviewSlot, index: number): SVGPathElement {
  let el = slot.paths[index];
  if (!el) {
    el = document.createElementNS(SVG_NS, "path");
    slot.pathGroup.appendChild(el);
    slot.paths.push(el);
  }
  return el;
}

function paintPreviewText(slot: PreviewSlot, shape: InkShape): void {
  const layout = shape.kind === "stroke" ? null : textLayout(shape);
  if (layout) {
    let textEl = slot.text;
    if (!textEl) {
      textEl = document.createElementNS(SVG_NS, "text");
      textEl.setAttribute("class", "ink-text");
      textEl.setAttribute("fill", INK_COLOR);
      slot.text = textEl;
    }
    textEl.style.display = "";
    if (slot.inner.lastChild !== textEl) slot.inner.appendChild(textEl);
    paintText(textEl, layout);
  } else if (slot.text) slot.text.style.display = "none";
}

function paintPreviewStroke(slot: PreviewSlot, shape: Extract<InkShape, { kind: "stroke" }>): void {
  const el = previewPathAt(slot, 0);
  el.style.display = "";
  paintFreehand(el, localizeInkShape(shape));
  el.setAttribute("fill", INK_COLOR);
  el.setAttribute("stroke", "none");
  el.removeAttribute("stroke-width");
  el.removeAttribute("stroke-dasharray");
  el.removeAttribute("stroke-dashoffset");
  for (let i = 1; i < slot.paths.length; i++) slot.paths[i]!.style.display = "none";
}

function paintPreviewOutline(slot: PreviewSlot, shape: RoughShape): void {
  const paths = computeRoughPaths(localizeInkShape(shape));
  const strokeW = roughStrokeWidth(shape);
  for (let i = 0; i < paths.length; i++) paintRoughPath(previewPathAt(slot, i), paths[i]!, strokeW);
  for (let i = paths.length; i < slot.paths.length; i++) slot.paths[i]!.style.display = "none";
}

export function renderPreviewSlot(slot: PreviewSlot, shape: InkShape): void {
  slot.outer.style.display = "";
  slot.outer.style.color = inkColorOf(shape) ?? "";
  if (shape.opacity === undefined || shape.opacity === 1) slot.outer.removeAttribute("opacity");
  else slot.outer.setAttribute("opacity", String(shape.opacity));
  setTransformAttr(slot.inner, inkRotateTransform(shape));
  paintPreviewText(slot, shape);

  if (shape.kind === "text") {
    slot.pathGroup.removeAttribute("transform");
    for (const path of slot.paths) path.style.display = "none";
    return;
  }

  setTransformAttr(slot.pathGroup, translateTransform(inkPathOrigin(shape)));
  if (shape.kind === "stroke") paintPreviewStroke(slot, shape);
  else paintPreviewOutline(slot, shape);
}
