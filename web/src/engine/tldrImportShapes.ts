import type { Point } from "../../../src/domain/geo";
import { isObj, type Loose } from "./loose";
import { TLDRAW_COLORS } from "./tldrawColors";
import { ORIGIN, looseObjects, looseString, byIndex, requireNumber, requirePoint } from "./tldrImportFields";
import { strokePoints } from "./tldrImportStrokes";
import { readText } from "./tldrImportText";

const palette = new Map(Object.entries(TLDRAW_COLORS));
const color = (v: unknown) => palette.get(looseString(v));

const isHex = (v: unknown) => /^#[a-f0-9]{6}$/i.test(looseString(v));

const WIDTHS = new Map([["s", 2], ["l", 7], ["xl", 12]]);
const FONT_SIZES = new Map([["s", 18], ["l", 36], ["xl", 44]]);

interface Native {
  readonly type: string;
  readonly p: Loose;
  readonly meta: Loose;
  readonly warnings: Set<string>;
  readonly scale: number;
  readonly width: number;
  readonly strokeWidth: number;
  readonly fontSize: number;
  readonly inkColor: unknown;
}

function readNative(type: string, p: Loose, meta: Loose, warnings: Set<string>): Native {
  const scale = requireNumber(p.scale, 1);
  const size = looseString(p.size);
  const width = (WIDTHS.get(size) ?? 4) * scale;
  const keepsColor = meta.draughPalette === p.color && isHex(meta.draughColor);
  return {
    type,
    p,
    meta,
    warnings,
    scale,
    width,
    strokeWidth: requireNumber(meta.draughStrokeWidth, width),
    fontSize: (FONT_SIZES.get(size) ?? 24) * scale,
    inkColor: keepsColor ? meta.draughColor : (color(p.color) ?? TLDRAW_COLORS.black),
  };
}

const INK_READERS = new Map<string, (native: Native) => Loose | null>([
  ["draw", readStroke],
  ["highlight", readStroke],
  ["text", readTextShape],
  ["geo", readGeo],
  ["note", readNote],
  ["line", readLine],
  ["arrow", readArrow],
]);

export function inkProps(type: string, p: Loose, meta: Loose, warnings: Set<string>): Loose | null {
  const read = INK_READERS.get(type);
  return read ? read(readNative(type, p, meta, warnings)) : null;
}

function readStroke({ type, p, meta, width, strokeWidth, fontSize, inkColor }: Native): Loose | null {
  const sx = requireNumber(p.scaleX, 1),
    sy = requireNumber(p.scaleY, 1);
  const points = looseObjects(p.segments)
    .flatMap(strokePoints)
    .map(([x, y, z]) => [x * sx, y * sy, z]);
  if (!points.length) return null;
  const highlighter = type === "highlight";
  return {
    kind: "stroke",
    points,
    color: inkColor,
    highlighter,
    size: requireNumber(meta.draughSize, highlighter ? fontSize * 1.12 : width),
    strokeWidth: meta.draughStrokeWidth === undefined ? undefined : strokeWidth,
  };
}

function fontFamily(p: Loose, meta: Loose): unknown {
  if (p.font !== "draw" && p.font) return p.font;
  return meta.draughFont === "excalidraw" ? "excalidraw" : "tldraw";
}

function labelColor(type: string, p: Loose, meta: Loose): unknown {
  const keepsColor = (type === "line" || p.labelColor === meta.draughLabelPalette) && isHex(meta.draughLabelColor);
  return keepsColor ? meta.draughLabelColor : color(p.labelColor);
}

function readLabel({ type, p, meta, warnings, inkColor }: Native) {
  const richText = readText(p.richText ?? meta.draughLineLabel, warnings);
  const text = richText.length ? richText.map((run) => run.text).join("") : looseString(p.text);
  if (text.length > (type === "text" ? 8000 : 500)) throw Error("A text or label exceeds Draugh’s character limit");
  const style = {
    color: inkColor,
    labelColor: labelColor(type, p, meta),
    autoSize: meta.draughAutoSize === true ? true : undefined,
    fontFamily: fontFamily(p, meta),
    align: p.align ?? p.textAlign,
    verticalAlign: p.verticalAlign,
    richText: richText.length ? richText : undefined,
  };
  return { text, style };
}

function readTextShape(native: Native): Loose {
  const { text, style } = readLabel(native);
  const size = native.fontSize;
  return { ...style, kind: "text", text, x: 0, y: size, size, autoSize: native.p.autoSize };
}

const STROKE_STYLE_BY_DASH = new Map<unknown, string>([["draw", "sketchy"], ["solid", "smooth"]]);

function readRough(native: Native): Loose {
  const { p, meta } = native;
  const { text, style } = readLabel(native);
  const flows = p.dash === "dashed" && meta.draughFlow === true;
  return {
    ...style,
    label: text || undefined,
    strokeWidth: native.strokeWidth,
    strokeStyle: flows ? "flow" : (STROKE_STYLE_BY_DASH.get(p.dash) ?? p.dash),
    fillStyle: p.fill,
  };
}

function warnMirrored({ p, warnings }: Native): void {
  if (p.flipX || p.flipY) warnings.add("Mirrored shapes use their original orientation");
}

function readGeo(native: Native): Loose | null {
  const { p } = native;
  const base = readRough(native);
  if (p.geo === "arrow" || p.geo === "line") return null;
  warnMirrored(native);
  const kind = p.geo === "rectangle" ? "rect" : p.geo;
  const w = requireNumber(p.w);
  const grow = requireNumber(p.growY, 0);
  return { ...base, kind, x1: 0, y1: 0, x2: w, y2: requireNumber(p.h) + grow };
}

function readNote(native: Native): Loose {
  const { p, meta, scale } = native;
  const base = readRough(native);
  warnMirrored(native);
  const w = 200 * scale;
  const grow = requireNumber(p.growY, 0);
  const h = grow ? w + grow * scale : w * requireNumber(meta.draughNoteRatio, 1);
  return { ...base, kind: "note", x1: 0, y1: 0, x2: w, y2: h };
}

function readLine(native: Native): Loose | null {
  const { p, meta } = native;
  const base = readRough(native);
  if (!isObj(p.points)) return null;
  const pts = Object.values(p.points).filter(isObj).sort(byIndex).map(requirePoint);
  if (pts.length < 2) return null;
  if (pts.length > 4098) throw Error("A line has more than 4,096 interior points");
  const start = pts[0]!,
    end = pts.at(-1)!;
  return {
    ...base,
    kind: "line",
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    arrowheadStart: meta.draughLineStart,
    arrowheadEnd: meta.draughLineEnd,
    waypoints: pts.slice(1, -1),
    spline: p.spline,
  };
}

const arrowEnd = (end: unknown, bound: Point) => (isObj(end) && end.type === "binding" ? bound : requirePoint(end));

function arrowCurve(a: Point, b: Point, bend: number): Point | undefined {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const k = (bend * 2) / (Math.hypot(dx, dy) || 1);
  return k ? { x: (b.x + a.x) / 2 - dy * k, y: (b.y + a.y) / 2 + dx * k } : undefined;
}

function readArrow(native: Native): Loose {
  const { p, meta } = native;
  const base = readRough(native);
  const waypoints = looseObjects(meta.draughWaypoints).map(requirePoint);
  if (waypoints.length > 4096) throw Error("An arrow has more than 4,096 interior points");
  const a = arrowEnd(p.start, ORIGIN),
    b = arrowEnd(p.end, { x: 120, y: 0 });
  const curve = arrowCurve(a, b, requireNumber(p.bend, 0));
  const bent = curve ? "curved" : "straight";
  return {
    ...base,
    kind: "arrow",
    x1: a.x,
    y1: a.y,
    x2: b.x,
    y2: b.y,
    waypoints: waypoints.length ? waypoints : undefined,
    spline: meta.draughSpline,
    arrowheadStart: p.arrowheadStart,
    arrowheadEnd: p.arrowheadEnd,
    curve,
    routing: p.kind === "elbow" ? "elbow" : bent,
  };
}
