import type { ArrowStyle, InkShape } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { Loose } from "./loose";
import { boundsCenter, rotatePoint } from "./planeGeometry";
import { linePolyline, lineRouting } from "./lineRouting";
import { inkShapeBounds } from "./inkShapeBounds";
import { strokeStyleOf } from "./inkStyle";
import { TLDRAW_COLORS } from "./tldrawColors";
import { documentText, fontName } from "./tldrExportText";

function paletteName(value: string | undefined): string {
  if (!value || !/^#[a-f0-9]{6}$/i.test(value)) return "black";
  const distance = (hex: string) =>
    [1, 3, 5].reduce((d, i) => d + (parseInt(hex.slice(i, i + 2), 16) - parseInt(value.slice(i, i + 2), 16)) ** 2, 0);
  return Object.entries(TLDRAW_COLORS).reduce((a, b) => (distance(a[1]) < distance(b[1]) ? a : b))[0];
}

export const fractionalIndexKey = (i: number) => "c" + i.toString(36).padStart(3, "0");
export const relativeTo = (p: Point, base: Point) => ({ x: p.x - base.x, y: p.y - base.y });

type Size = "s" | "m" | "l" | "xl";
type InkOf<Kind extends InkShape["kind"]> = Extract<InkShape, { kind: Kind }>;
export type RoughShape = Extract<InkShape, { x1: number }>;

interface Pen {
  readonly bounds: Bounds;
  readonly base: { readonly color: string; readonly size: Size; readonly scale: number };
  readonly meta: Loose;
  readonly warnings: Set<string>;
}

interface NativeShape {
  readonly type: string;
  readonly props: Loose;
}

function sizeName(strokeWidth: number): Size {
  if (strokeWidth <= 2) return "s";
  if (strokeWidth <= 4) return "m";
  return strokeWidth <= 7 ? "l" : "xl";
}

export function writeInk(s: InkShape, warnings: Set<string>) {
  const bounds = inkShapeBounds(s);
  const visibleColor = s.kind === "text" ? (s.labelColor ?? s.color) : s.color;
  const color = paletteName(visibleColor);
  const base = { color, size: sizeName(s.strokeWidth ?? 4), scale: 1 };
  const meta: Loose = { draughColor: visibleColor, draughPalette: color, draughStrokeWidth: s.strokeWidth };
  const { type, props } = writeShape(s, { bounds, base, meta, warnings });
  const rotation = s.rotation ?? 0;
  const at = rotatePoint(bounds, boundsCenter(bounds), rotation);
  return { type, props, meta, x: at.x, y: at.y, rotation, opacity: Math.max(0, Math.min(1, s.opacity ?? 1)) };
}

function writeShape(s: InkShape, pen: Pen): NativeShape {
  if (s.kind === "stroke") return writeStroke(s, pen);
  if (s.kind === "text") return writeText(s, pen);
  const label = writeLabel(s, pen);
  const stroke = { dash: writeDash(s, pen), fill: fillName(s.fillStyle) };
  if (s.kind === "line") return writeLine(s, pen, label.richText, stroke.dash);
  if (s.kind === "arrow") return writeArrow(s, pen, { ...label, ...stroke });
  const align = { align: s.align ?? "middle", verticalAlign: s.verticalAlign ?? "middle" };
  if (s.kind === "note") return writeNote(pen, { ...label, ...align });
  return writeGeo(s, pen, { ...label, ...align, ...stroke });
}

function writeStroke(s: InkOf<"stroke">, { bounds, base, meta }: Pen): NativeShape {
  const points = s.points.map(([x, y, z]) => ({ x: x - bounds.x, y: y - bounds.y, z }));
  const defaultWeight = s.highlighter
    ? { s: 18, m: 24, l: 36, xl: 44 }[base.size] * 1.12
    : { s: 2, m: 3.5, l: 5, xl: 10 }[base.size];
  const props = {
    ...base,
    scale: Math.max(0.1, (s.size * (s.strokeWidth ?? 4)) / 4) / defaultWeight,
    segments: [{ type: "free", points }],
    isComplete: true,
    isPen: points.some((p) => p.z !== 0.5),
  };
  meta.draughSize = s.size;
  return s.highlighter
    ? { type: "highlight", props }
    : { type: "draw", props: { ...props, dash: "draw", fill: "none", isClosed: false } };
}

function writeText(s: InkOf<"text">, { bounds, base, meta }: Pen): NativeShape {
  if (s.fontFamily === "excalidraw" || !s.fontFamily) meta.draughFont = "excalidraw";
  return {
    type: "text",
    props: {
      ...base,
      font: fontName(s.fontFamily),
      richText: documentText(s.text, s.richText),
      w: Math.max(1, bounds.w),
      size: "m",
      scale: Math.max(1, s.size) / 24,
      autoSize: s.autoSize ?? true,
      textAlign: s.align ?? "start",
    },
  };
}

function writeLabel(s: RoughShape, { meta }: Pen) {
  if (s.fontFamily === "excalidraw") meta.draughFont = "excalidraw";
  const labelColor = paletteName(s.labelColor ?? (s.fillStyle === "fill" ? "#ffffff" : s.color));
  if (s.labelColor) {
    meta.draughLabelColor = s.labelColor;
    meta.draughLabelPalette = labelColor;
  }
  if (s.autoSize) meta.draughAutoSize = true;
  return { font: fontName(s.fontFamily), richText: documentText(s.label ?? "", s.richText), labelColor };
}

const DASHES: Record<ArrowStyle, string> = {
  smooth: "solid",
  sketchy: "draw",
  dashed: "dashed",
  dotted: "dotted",
  flow: "dashed",
  none: "none",
};

function writeDash(s: RoughShape, { meta, warnings }: Pen): string {
  const style = strokeStyleOf(s);
  if (style === "flow") {
    meta.draughFlow = true;
    warnings.add("Flow arrows appear dashed in tldraw");
  }
  return DASHES[style];
}

function fillName(fill: RoughShape["fillStyle"]): string {
  return fill === "hachure" || fill === "cross-hatch" ? "pattern" : (fill ?? "none");
}

const hasArrowhead = (head: RoughShape["arrowheadStart"]): boolean => Boolean(head) && head !== "none";

function writeLineMeta(s: RoughShape, { meta, warnings }: Pen, richText: Loose): void {
  if (hasArrowhead(s.arrowheadStart) || hasArrowhead(s.arrowheadEnd)) {
    meta.draughLineStart = s.arrowheadStart;
    meta.draughLineEnd = s.arrowheadEnd;
    warnings.add("Line markers are only visible in Draugh");
  }
  if (s.label || s.richText?.length) {
    meta.draughLineLabel = richText;
    warnings.add("Line labels are only visible in Draugh");
  }
}

function writeLine(s: RoughShape, pen: Pen, richText: Loose, dash: string): NativeShape {
  writeLineMeta(s, pen, richText);
  const { bounds, base } = pen;
  const route = lineRouting(s);
  const vertices = route !== "elbow" && s.waypoints?.length ? s.waypoints : null;
  const pts = vertices ? [{ x: s.x1, y: s.y1 }, ...vertices, { x: s.x2, y: s.y2 }] : linePolyline(s);
  const points = Object.fromEntries(
    pts.map((pt, i) => {
      const key = fractionalIndexKey(i);
      return [key, { id: key, index: key, ...relativeTo(pt, bounds) }];
    }),
  );
  const spline = route === "curved" && vertices ? "cubic" : "line";
  return { type: "line", props: { ...base, dash, points, spline } };
}

function arrowBend(s: RoughShape): number {
  if (!s.curve || lineRouting(s) !== "curved") return 0;
  const dx = s.x2 - s.x1,
    dy = s.y2 - s.y1;
  return ((s.curve.y - s.y1) * dx - (s.curve.x - s.x1) * dy) / (2 * (Math.hypot(dx, dy) || 1));
}

function writeArrow(s: RoughShape, { bounds, base, meta, warnings }: Pen, style: Loose): NativeShape {
  if (s.waypoints?.length) {
    meta.draughWaypoints = s.waypoints.map((p) => relativeTo(p, bounds));
    meta.draughSpline = s.spline;
    warnings.add("Intermediate arrow vertices are only visible in Draugh");
  }
  return {
    type: "arrow",
    props: {
      ...base,
      ...style,
      start: relativeTo({ x: s.x1, y: s.y1 }, bounds),
      end: relativeTo({ x: s.x2, y: s.y2 }, bounds),
      kind: s.routing === "elbow" ? "elbow" : "arc",
      bend: arrowBend(s),
      elbowMidPoint: 0.5,
      labelPosition: 0.5,
      arrowheadStart: s.arrowheadStart ?? "none",
      arrowheadEnd: s.arrowheadEnd ?? "arrow",
    },
  };
}

function writeNote({ bounds, base, meta, warnings }: Pen, style: Loose): NativeShape {
  const scale = Math.max(1, bounds.w) / 200;
  if (bounds.h < bounds.w) {
    meta.draughNoteRatio = bounds.h / bounds.w;
    warnings.add("Wide notes appear square in tldraw");
  }
  return {
    type: "note",
    props: {
      ...base,
      ...style,
      url: "",
      scale,
      growY: Math.max(0, bounds.h / scale - 200),
      fontSizeAdjustment: 1,
      textLastEditedBy: null,
    },
  };
}

function writeGeo(s: RoughShape, { bounds, base }: Pen, style: Loose): NativeShape {
  return {
    type: "geo",
    props: {
      ...base,
      ...style,
      geo: s.kind === "rect" ? "rectangle" : s.kind,
      w: Math.max(1, bounds.w),
      h: Math.max(1, bounds.h),
      growY: 0,
      url: "",
      flipX: false,
      flipY: false,
    },
  };
}
