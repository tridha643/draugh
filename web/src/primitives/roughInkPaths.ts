import rough from "roughjs";
import type { RoughGenerator } from "roughjs/bin/generator";
import { pathDashes, type PathDashes } from "../engine/dashes";
import { geoPaths, diamondPoints } from "../engine/geo";
import { fillStyleOf, strokeStyleOf } from "../engine/inkStyle";
import { smoothLinePaths } from "../engine/lineRouting";
import type { Outline, Bounds } from "../../../src/domain/geo";
import type { ArrowStyle, FillStyle, InkShape } from "../types";
import { DEFAULT_STROKE_WIDTH } from "./inkStrokePath";

export const SVG_NS = "http://www.w3.org/2000/svg";
export const INK_COLOR = "currentColor";

let generator: RoughGenerator | null = null;
function roughGen(): RoughGenerator {
  generator ??= rough.svg(document.createElementNS(SVG_NS, "svg")).generator;
  return generator;
}

export interface RoughPath extends PathDashes {
  readonly d: string;
  readonly kind: "stroke" | "sketch" | "solid" | "semi" | "fill" | "detail";
}

const PATH_KINDS: Readonly<Record<string, RoughPath["kind"]>> = { fillSketch: "sketch", fillPath: "solid" };
const pathKind = (type: string): RoughPath["kind"] => PATH_KINDS[type] ?? "stroke";

export const ROUGH_STYLE: Record<RoughPath["kind"], { fill: string; stroke: string; width: string; opacity: string }> = {
  stroke: { fill: "none", stroke: INK_COLOR, width: "1.6", opacity: "1" },
  detail: { fill: "none", stroke: "var(--ground, white)", width: "1.6", opacity: "1" },
  sketch: { fill: "none", stroke: INK_COLOR, width: "0.7", opacity: "0.38" },
  solid: { fill: INK_COLOR, stroke: "none", width: "0", opacity: "0.2" },
  semi: { fill: INK_COLOR, stroke: "none", width: "0", opacity: "0.45" },
  fill: { fill: INK_COLOR, stroke: "none", width: "0", opacity: "1" },
};

const ROUGH_WIDTH_PER_UNIT = 0.4;
export const roughStrokeWidth = (shape: InkShape): number => (shape.strokeWidth ?? DEFAULT_STROKE_WIDTH) * ROUGH_WIDTH_PER_UNIT;

const MAX_ROUGH_DIAGONAL = 4096;

export type RoughShape = Extract<InkShape, { x1: number }>;
type RoughOptions = Parameters<RoughGenerator["path"]>[1];

const HATCH_FILLS: ReadonlySet<FillStyle> = new Set(["hachure", "cross-hatch", "pattern", "lined-fill"]);
const PRIMITIVE_FILLS: ReadonlySet<FillStyle> = new Set(["none", "hachure", "cross-hatch", "solid"]);
const WASH_KINDS: Partial<Record<FillStyle, RoughPath["kind"]>> = { solid: "solid", semi: "semi", fill: "fill", "lined-fill": "solid" };

interface RoughPen {
  readonly oversized: boolean;
  readonly stroke: ArrowStyle;
  readonly strokeWidth: number;
  readonly opts: RoughOptions & { readonly seed: number };
}

function isOversized({ kind, x1, y1, x2, y2 }: RoughShape): boolean {
  return kind !== "line" && kind !== "arrow" &&
    (Math.hypot(x2 - x1, y2 - y1) > MAX_ROUGH_DIAGONAL || Math.max(Math.abs(x1), Math.abs(y1)) > 2 ** 50);
}

function paintOutline(paths: RoughPath[], pen: RoughPen, d: string, direction: "forward" | "reverse" | "closed"): void {
  if (!pen.oversized && pen.stroke === "sketchy") {
    const g = roughGen();
    for (const set of g.path(d, pen.opts).sets) paths.push({ d: g.opsToPath(set, 2), kind: "stroke" });
  } else if (pen.stroke !== "none") {
    paths.push({ d, kind: "stroke", ...pathDashes(pen.stroke, d, pen.strokeWidth, direction) });
  }
}

function connectorPaths(shape: RoughShape, kind: "line" | "arrow", pen: RoughPen): RoughPath[] {
  if (pen.stroke === "none") return [];
  const paths: RoughPath[] = [];
  const { shaft, head, tail } = smoothLinePaths({ ...shape, kind });
  paintOutline(paths, pen, shaft, tail && !head ? "reverse" : "forward");
  for (const d of [tail, head]) {
    if (!d) continue;
    if (d.endsWith("Z")) paths.push({ d, kind: "fill" });
    else if (pen.stroke === "sketchy") paintOutline(paths, pen, d, "forward");
    else paths.push({ d, kind: "stroke" });
  }
  return paths;
}

function sketchOptions(opts: RoughPen["opts"], style: FillStyle) {
  return {
    ...opts,
    fill: style === "none" ? undefined : INK_COLOR,
    fillStyle: style === "none" ? "hachure" : style,
    hachureGap: style === "cross-hatch" ? 9 : 7,
    hachureAngle: -41,
    fillWeight: 0.7,
  };
}

type BasicKind = "rect" | "diamond" | "ellipse";
const isBasicKind = (kind: Outline): kind is BasicKind => kind === "rect" || kind === "diamond" || kind === "ellipse";

function legacySeededPrimitivePaths(kind: BasicKind, b: Bounds, sketch: RoughOptions): RoughPath[] {
  const g = roughGen();
  const drawable = kind === "rect" ? g.rectangle(b.x, b.y, b.w, b.h, sketch)
    : kind === "diamond" ? g.polygon(diamondPoints(b).map((p): [number, number] => [p.x, p.y]), sketch)
    : g.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, sketch);
  return drawable.sets.map((set) => ({ d: g.opsToPath(set, 2), kind: pathKind(set.type) }));
}

function fillPaths(style: FillStyle, outline: string, sketch: ReturnType<typeof sketchOptions>): RoughPath[] {
  const paths: RoughPath[] = [];
  const wash = WASH_KINDS[style];
  if (wash) paths.push({ d: outline, kind: wash });
  if (HATCH_FILLS.has(style)) {
    const g = roughGen();
    const hatch = style === "pattern" || style === "lined-fill"
      ? { ...sketch, fillStyle: style === "pattern" ? "cross-hatch" : "hachure", roughness: 0, disableMultiStrokeFill: true, fillWeight: 1.2 }
      : sketch;
    for (const set of g.path(outline, { ...hatch, stroke: "none" }).sets) {
      paths.push({ d: g.opsToPath(set, 2), kind: "sketch" });
    }
  }
  return paths;
}

function closedShapePaths(shape: RoughShape, kind: Outline, pen: RoughPen): RoughPath[] {
  const { x1, y1, x2, y2 } = shape;
  const fill = fillStyleOf(shape);
  const style = pen.oversized && HATCH_FILLS.has(fill) ? "solid" : fill;
  const b = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  const sketch = sketchOptions(pen.opts, style);
  if (isBasicKind(kind) && !pen.oversized && pen.stroke === "sketchy" && PRIMITIVE_FILLS.has(style)) return legacySeededPrimitivePaths(kind, b, sketch);

  const { outline, detail } = geoPaths(kind, b);
  const paths = fillPaths(style, outline, sketch);
  paintOutline(paths, pen, outline, "closed");
  if (detail) paths.push({ d: detail, kind: style === "fill" ? "detail" : "stroke" });
  return paths;
}

export function computeRoughPaths(shape: RoughShape, strokeWidth = roughStrokeWidth(shape)): RoughPath[] {
  const { kind } = shape;
  const pen: RoughPen = {
    oversized: isOversized(shape),
    stroke: strokeStyleOf(shape),
    strokeWidth,
    opts: { seed: shape.seed, stroke: INK_COLOR, strokeWidth, roughness: 1.1, bowing: 1.2 },
  };
  if (kind === "line" || kind === "arrow") return connectorPaths(shape, kind, pen);
  return closedShapePaths(shape, kind, pen);
}
