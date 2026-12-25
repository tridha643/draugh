import { wrapLabel } from "../../../src/domain/text-fonts";
import { isLineShape } from "../engine/rigShapes";
import { lineMidpoint } from "../engine/lineHandles";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import type { InkShape, RichTextRun, TextAlign } from "../types";

type Labelled = Exclude<InkShape, { kind: "stroke" }>;
const fraction = { start: 0, middle: 0.5, end: 1 };

export function textLayout(shape: Labelled) {
  const b = inkShapeBounds(shape);
  if (shape.kind === "text") {
    const align = shape.align ?? "start";
    return { ...shape, align, x: shape.x + b.w * fraction[align], onLine: false };
  }
  if (!shape.label) return null;
  const line = isLineShape(shape);
  const center = line ? lineMidpoint({ ...shape, rotation: 0 }) : { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const text = !line && (shape.kind === "note" || shape.autoSize) ? wrapLabel(shape.label, b.w) : shape.label;
  const lines = text.split("\n");
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const narrow = shape.kind === "triangle" || shape.kind === "star" || shape.kind === "diamond";
  const width = b.w * (narrow ? 0.4 : 0.76);
  const height = shape.autoSize ? Math.max(0, b.h - 24) : b.h * 0.6;
  const size = line ? 16 : Math.min(20, width / (longest * 0.62), height / (lines.length * 1.35));
  const align: TextAlign = shape.align ?? "middle";
  const x = center.x + (line ? 0 : width * (fraction[align] - 0.5));
  const offset = (fraction[shape.verticalAlign ?? "middle"] - 0.5) * (height - lines.length * size * 1.35);
  const y = center.y + (shape.kind === "triangle" ? b.h * 0.15 : 0) + (line ? -size : offset);
  return {
    x,
    y: y + (0.35 - (lines.length - 1) * 0.675) * size,
    size,
    text,
    align,
    onLine: line,
    richText: shape.richText,
    fontFamily: shape.fontFamily ?? "tldraw",
    labelColor: shape.labelColor ?? (shape.fillStyle === "fill" ? "var(--ground, white)" : undefined),
  };
}

type Layout = NonNullable<ReturnType<typeof textLayout>>;

function spans(layout: Layout) {
  const result: { text: string; start: boolean; style: React.CSSProperties }[] = [];
  const runs = layout.richText?.length ? layout.richText : [{ text: layout.text }];
  let offset = 0;
  let start = true;
  for (const run of runs) {
    const style = runStyle(run);
    const chunk = layout.text.slice(offset, offset + run.text.length);
    offset += run.text.length;
    chunk.split("\n").forEach((text, i) => {
      if (i) start = true;
      if (text || start) result.push({ text, start, style });
      start = false;
    });
  }
  if (offset !== layout.text.length)
    return layout.text.split("\n").map((text) => ({ text, start: true, style: runStyle({ text }) }));
  return result;
}

function runStyle(run: RichTextRun) {
  return {
    fontWeight: run.bold ? "bold" : "",
    fontStyle: run.italic ? "italic" : "",
    fontFamily: run.code ? "var(--mono, monospace)" : "",
    textDecoration: [run.strike ? "line-through" : "", run.underline ? "underline" : ""].join(" ").trim(),
  };
}

export function InkText({ layout }: { layout: Layout }) {
  return (
    <text
      x={layout.x}
      y={layout.y}
      textAnchor={layout.align}
      className="ink-text"
      data-font={layout.fontFamily ?? "excalidraw"}
      data-on-line={layout.onLine || undefined}
      fontSize={layout.size}
      fill={layout.labelColor ?? "currentColor"}
      xmlSpace="preserve"
    >
      {spans(layout).map(({ text, start, style }, i) => (
        <tspan key={i} x={start ? layout.x : undefined} dy={start ? (i ? "1.35em" : 0) : undefined} style={style}>
          {text}
        </tspan>
      ))}
    </text>
  );
}

export function paintText(el: SVGTextElement, layout: Layout) {
  el.setAttribute("text-anchor", layout.align);
  el.setAttribute("fill", layout.labelColor ?? "currentColor");
  el.setAttribute("x", String(layout.x));
  el.setAttribute("y", String(layout.y));
  el.setAttribute("font-size", String(layout.size));
  el.setAttribute("data-font", layout.fontFamily ?? "excalidraw");
  el.toggleAttribute("data-on-line", layout.onLine);
  el.setAttribute("xml:space", "preserve");
  const parts = spans(layout);
  while (el.childNodes.length > parts.length) el.removeChild(el.lastChild!);
  parts.forEach(({ text, start, style }, i) => {
    let span = el.childNodes[i] as SVGTSpanElement | undefined;
    if (!span) span = el.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "tspan"));
    if (start) {
      span.setAttribute("x", String(layout.x));
      span.setAttribute("dy", i ? "1.35em" : "0");
    } else {
      span.removeAttribute("x");
      span.removeAttribute("dy");
    }
    Object.assign(span.style, style);
    span.textContent = text;
  });
}
