import type { ArrowStyle, Board, CanvasFrame, InkShape, RichTextRun, TextStyle } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { primitiveFrames, primitiveToInk } from "./agentCanvas";
import type { Loose } from "./loose";
import { boundsCenter, linePolyline, lineRouting, rotatePoint, inkShapeBounds, strokeStyleOf } from "./riggingGeometry";
import { TLDRAW_COLORS } from "./tldrawColors";

// Native tldraw v5.7 record versions. Draw and highlight use their portable point-array
// versions so the receiving editor can migrate them to its own compact pen encoding.
const sequences = {
  "com.tldraw.store": 5,
  "com.tldraw.asset": 1,
  "com.tldraw.camera": 1,
  "com.tldraw.document": 2,
  "com.tldraw.instance": 26,
  "com.tldraw.instance_page_state": 5,
  "com.tldraw.page": 1,
  "com.tldraw.instance_presence": 6,
  "com.tldraw.pointer": 1,
  "com.tldraw.shape": 4,
  "com.tldraw.user": 1,
  "com.tldraw.asset.image": 6,
  "com.tldraw.asset.video": 5,
  "com.tldraw.asset.bookmark": 2,
  "com.tldraw.shape.arrow": 8,
  "com.tldraw.shape.bookmark": 4,
  "com.tldraw.shape.draw": 2,
  "com.tldraw.shape.embed": 4,
  "com.tldraw.shape.frame": 1,
  "com.tldraw.shape.geo": 14,
  "com.tldraw.shape.group": 0,
  "com.tldraw.shape.highlight": 1,
  "com.tldraw.shape.image": 7,
  "com.tldraw.shape.line": 5,
  "com.tldraw.shape.note": 15,
  "com.tldraw.shape.text": 4,
  "com.tldraw.shape.video": 6,
  "com.tldraw.binding.arrow": 1,
};

function paletteName(value: string | undefined): string {
  if (!value || !/^#[a-f0-9]{6}$/i.test(value)) return "black";
  const distance = (hex: string) =>
    [1, 3, 5].reduce((d, i) => d + (parseInt(hex.slice(i, i + 2), 16) - parseInt(value.slice(i, i + 2), 16)) ** 2, 0);
  return Object.entries(TLDRAW_COLORS).reduce((a, b) => (distance(a[1]) < distance(b[1]) ? a : b))[0];
}

function documentText(text: string, runs?: readonly RichTextRun[]) {
  const content: { type: string; content: Loose[] }[] = [{ type: "paragraph", content: [] }];
  for (const run of runs?.length ? runs : [{ text }]) {
    const marks = Object.entries(run)
      .filter(([, v]) => v === true)
      .map(([type]) => ({ type }));
    run.text.split("\n").forEach((part, i) => {
      if (i) content.push({ type: "paragraph", content: [] });
      if (part) content.at(-1)!.content.push({ type: "text", text: part, marks });
    });
  }
  return { type: "doc", content };
}

// Fractional indexing: 'c' introduces a three-digit integer. All canvas limits fit.
const indexKey = (i: number) => "c" + i.toString(36).padStart(3, "0");
const relative = (p: Point, base: Point) => ({ x: p.x - base.x, y: p.y - base.y });

type Size = "s" | "m" | "l" | "xl";
type InkOf<Kind extends InkShape["kind"]> = Extract<InkShape, { kind: Kind }>;
type RoughShape = Extract<InkShape, { x1: number }>;

/** What every writer shares: the shape's bounds, its tldraw color and size, and where Draugh-only details go. */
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

function writeInk(s: InkShape, warnings: Set<string>) {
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

const fontName = (font: TextStyle["fontFamily"]) =>
  font === "excalidraw" || font === "tldraw" || !font ? "draw" : font;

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

/** Keep what a native line can't show in its metadata. */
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
      const key = indexKey(i);
      return [key, { id: key, index: key, ...relative(pt, bounds) }];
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
    meta.draughWaypoints = s.waypoints.map((p) => relative(p, bounds));
    meta.draughSpline = s.spline;
    warnings.add("Intermediate arrow vertices are only visible in Draugh");
  }
  return {
    type: "arrow",
    props: {
      ...base,
      ...style,
      start: relative({ x: s.x1, y: s.y1 }, bounds),
      end: relative({ x: s.x2, y: s.y2 }, bounds),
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

/** Finds or creates the native group record for one Draugh group under one parent. */
function groupWriter(records: Loose[]) {
  const groups = new Map<string, string>();
  return (parentId: string, groupId: string): string => {
    const key = JSON.stringify([parentId, groupId]);
    const existing = groups.get(key);
    if (existing) return existing;
    const id = "shape:g" + groups.size;
    groups.set(key, id);
    records.push({
      id,
      type: "group",
      typeName: "shape",
      x: 0,
      y: 0,
      parentId,
      index: indexKey(records.length),
      isLocked: false,
      rotation: 0,
      opacity: 1,
      props: {},
      meta: {},
    });
    return id;
  };
}

/** Where a side sits along one axis, from 0 to 1. */
function along(anchor: string, low: string, high: string): number {
  if (anchor.includes(low)) return 0;
  return anchor.includes(high) ? 1 : 0.5;
}

function writeBindings(s: RoughShape, ids: ReadonlyMap<string, string>, records: Loose[], warnings: Set<string>) {
  for (const [terminal, binding] of [["start", s.startBinding], ["end", s.endBinding]] as const) {
    if (!binding) continue;
    const toId = ids.get(binding.targetId);
    if (!toId || binding.targetKind === "card" || s.kind === "line") {
      warnings.add("Some connectors are exported unbound");
      continue;
    }
    const normalizedAnchor = { x: along(binding.anchor, "w", "e"), y: along(binding.anchor, "n", "s") };
    records.push({
      typeName: "binding",
      type: "arrow",
      id: "binding:b" + records.length,
      fromId: ids.get(s.id),
      toId,
      meta: {},
      props: { terminal, normalizedAnchor, isPrecise: true, isExact: false, snap: "none" },
    });
  }
}

export function exportTldr(board: Board) {
  const warnings = new Set<string>();
  if (board.cards.length || board.marks.length || board.edges.length)
    warnings.add("Cards, marks and card connections stay in Draugh");
  const primitives = board.primitives ?? [];
  const frames = [...board.frames, ...primitiveFrames(primitives)];
  const ink = [...board.ink.filter((s) => !s.markId), ...primitives.flatMap((p) => primitiveToInk(p) ?? [])];
  if (!frames.length && !ink.length) throw Error("No canvas shapes or frames to export");
  const page = "page:main";
  const records: Loose[] = [
    { typeName: "document", id: "document:document", gridSize: 10, name: "Draugh", meta: {} },
    { typeName: "page", id: page, name: "Canvas", index: "a1", meta: {} },
  ];
  const frameById = new Map(frames.map((f) => [f.id, f]));
  const ids = new Map([...frames, ...ink].map((s, i) => [s.id, "shape:d" + i]));
  if (ids.size !== frames.length + ink.length) throw Error("Rename duplicate canvas IDs before exporting");
  const groupFor = groupWriter(records);
  for (const s of [...frames, ...ink]) {
    const parent = s.parentId ? frameById.get(s.parentId) : undefined;
    const holder = parent ? ids.get(parent.id)! : page;
    const parentId = s.groupId ? groupFor(holder, s.groupId) : holder;
    const item = "kind" in s ? writeInk(s, warnings) : writeFrame(s);
    records.push({
      ...item,
      ...relative(item, parent ?? { x: 0, y: 0 }),
      id: ids.get(s.id),
      typeName: "shape",
      index: indexKey(records.length),
      parentId,
      isLocked: s.locked ?? false,
    });
    if ("kind" in s && (s.kind === "line" || s.kind === "arrow")) writeBindings(s, ids, records, warnings);
  }
  return {
    json: JSON.stringify({ tldrawFileFormatVersion: 1, schema: { schemaVersion: 2, sequences }, records }),
    warnings: Array.from(warnings),
  };
}

function writeFrame(f: CanvasFrame) {
  return {
    type: "frame",
    x: f.x,
    y: f.y,
    rotation: 0,
    opacity: 1,
    meta: { draughClip: f.clip },
    props: { name: f.name, w: Math.max(1, f.w), h: Math.max(1, f.h), color: "black" },
  };
}
