import { MAX_BODY_BYTES, MAX_CANVAS_FRAMES, MAX_CANVAS_SHAPES } from "../../../src/domain/limits";
import {
  type Board,
  type CanvasFrame,
  type InkPoint,
  type InkShape,
  type RichTextRun,
} from "../types";
import { SNAP_ANCHORS } from "../../../src/domain/board-values";
import type { Bounds, Point } from "../../../src/domain/geo";
import { primitiveFrames, primitiveToInk, seedOf } from "./agentCanvas";
import { unionBoundsOrNull } from "./camera";
import { isObj, type Loose } from "./loose";
import { translateShape } from "./rigging";
import { boundsCenter, rotatedShapeBounds, rotatePoint, inkShapeBounds } from "./riggingGeometry";
import { isLineInk, lineEnd, snapTargets, type SnapTarget } from "./snap";
import { TLDRAW_COLORS } from "./tldrawColors";
import { isFiniteNumber, optionalString, readString, toArray } from "./server-sync/wireFields";
import { toInkShape } from "./server-sync/wireDecode";

const ORIGIN = { x: 0, y: 0 };
const looseObjects = (v: unknown): Loose[] => toArray(v).filter(isObj);
const looseString = (v: unknown) => readString(v, "");
const byIndex = (a: Loose, b: Loose) => (looseString(a.index) < looseString(b.index) ? -1 : looseString(a.index) > looseString(b.index) ? 1 : 0);
const palette = new Map(Object.entries(TLDRAW_COLORS));
const color = (v: unknown) => palette.get(looseString(v));

function requireNumber(v: unknown, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (!isFiniteNumber(v)) throw Error("Invalid coordinates in .tldr file");
  return v;
}

function requirePoint(v: unknown): Point {
  if (!isObj(v)) throw Error("Invalid point in .tldr file");
  return { x: requireNumber(v.x), y: requireNumber(v.y) };
}

// why: older webviews have no `DataView.getFloat16`.
function float16FromBits(bits: number): number {
  const e = (bits >> 10) & 31;
  const m = bits & 1023;
  return (bits & 32768 ? -1 : 1) * (e === 31 ? NaN : e === 0 ? m * 2 ** -24 : (1024 + m) * 2 ** (e - 25));
}

function unpackPenPoints(view: DataView, delta: boolean, dim: 2 | 3): InkPoint[] {
  const points: InkPoint[] = [];
  const values = [0, 0, 0.5];
  let cursor = 0;
  if (delta && view.byteLength > 0) {
    for (let i = 0; i < dim; i++) values[i] = requireNumber(view.getFloat32(i * 4, true));
    points.push([values[0]!, values[1]!, values[2]!]);
    cursor = dim * 4;
  }
  while (cursor < view.byteLength) {
    for (let i = 0; i < dim; i++) {
      const previous = delta ? values[i]! : 0;
      values[i] = requireNumber(previous + float16FromBits(view.getUint16(cursor, true)));
      cursor += 2;
    }
    points.push([values[0]!, values[1]!, values[2]!]);
  }
  return points;
}

function strokePoints(segment: Loose): InkPoint[] {
  if (Array.isArray(segment.points))
    return looseObjects(segment.points).map((p) => [requireNumber(p.x), requireNumber(p.y), requireNumber(p.z, 0.5)]);
  const bytes = Uint8Array.from(atob(looseString(segment.path ?? segment.points)), (c) => c.charCodeAt(0));
  const delta = optionalString(segment.path) !== undefined;
  return unpackPenPoints(new DataView(bytes.buffer), delta, segment.dim === 2 ? 2 : 3);
}

const TEXT_FLAGS: ReadonlySet<unknown> = new Set(["bold", "italic", "strike", "underline", "code"]);
const LIST_TYPES: ReadonlySet<unknown> = new Set(["bulletList", "orderedList", "taskList"]);
const BLOCK_TYPES: ReadonlySet<unknown> = new Set(["paragraph", "heading", "codeBlock", ...LIST_TYPES]);

function flaggedRun(text: string, marks: Loose[], warnings: Set<string>): RichTextRun {
  const flags: Loose = {};
  for (const { type } of marks) {
    if (TEXT_FLAGS.has(type)) flags[looseString(type)] = true;
    else warnings.add("Some text formatting was simplified");
  }
  return { text, ...flags };
}

function listMarker({ type, attrs }: Loose, item: Loose, index: number): string {
  if (type === "orderedList") {
    const start = isObj(attrs) && isFiniteNumber(attrs.start) ? attrs.start : 1;
    return `${start + index}. `;
  }
  if (type !== "taskList") return "• ";
  return isObj(item.attrs) && item.attrs.checked === true ? "☑ " : "☐ ";
}

function readText(doc: unknown, warnings: Set<string>): RichTextRun[] {
  const runs: RichTextRun[] = [];
  const append = (run: RichTextRun) => {
    const last = runs.at(-1);
    if (last && Object.keys(last).length === 1 && Object.keys(run).length === 1)
      runs[runs.length - 1] = { text: last.text + run.text };
    else runs.push(run);
  };
  function visit(node: Loose, depth: number, indent = "") {
    if (depth > 32) throw Error("Text is nested too deeply");
    if (node.type === "hardBreak") append({ text: "\n" });
    const text = looseString(node.text);
    if (text) append(flaggedRun(text, looseObjects(node.marks), warnings));
    const isList = LIST_TYPES.has(node.type);
    looseObjects(node.content).forEach((child, i) => {
      if (i && (isList || BLOCK_TYPES.has(child.type))) append({ text: "\n" + indent });
      if (isList) append({ text: listMarker(node, child, i) });
      visit(child, depth + 1, isList ? indent + "  " : indent);
    });
  }
  if (isObj(doc)) visit(doc, 0);
  if (runs.length > 256) {
    warnings.add("Some text formatting was simplified");
    return [{ text: runs.map((r) => r.text).join("") }];
  }
  return runs;
}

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

function inkProps(type: string, p: Loose, meta: Loose, warnings: Set<string>): Loose | null {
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

function port(anchor: Point) {
  const angle = Math.atan2(anchor.y - 0.5, anchor.x - 0.5);
  return SNAP_ANCHORS[(Math.round((angle * 4) / Math.PI) + 10) % 8];
}

type Transform = Point & { rotation: number; parentId?: string; groupId?: string; locked?: boolean };
type Page = { ink: InkShape[]; frames: CanvasFrame[] };
type Endpoints = { start?: Loose; end?: Loose };

function inlineBindings(props: Loose): Endpoints {
  const ends: Endpoints = {};
  for (const end of ["start", "end"] as const) {
    const terminal = props[end];
    if (isObj(terminal) && terminal.type === "binding") ends[end] = { toId: terminal.boundShapeId, props: terminal };
  }
  return ends;
}

function indexShapes(records: Loose[], prefix: string) {
  const ids = new Map<string, string>();
  const children = new Map<string, Loose[]>();
  for (const r of records) {
    if (r.typeName !== "shape") continue;
    const id = looseString(r.id);
    if (!id || ids.has(id)) throw Error("Missing or duplicate .tldr shape ID");
    ids.set(id, prefix + "-" + ids.size);
    const parent = looseString(r.parentId);
    const siblings = children.get(parent) ?? [];
    siblings.push(r);
    children.set(parent, siblings);
  }
  return { ids, children };
}

function indexBindings(records: Loose[], ids: ReadonlyMap<string, string>): Map<string, Endpoints> {
  const bindings = new Map<string, Endpoints>();
  const bind = (id: unknown, ends: Endpoints) => {
    const from = ids.get(looseString(id));
    if (from && (ends.start || ends.end)) bindings.set(from, { ...bindings.get(from), ...ends });
  };
  const arrows = records.filter((r) => r.type === "arrow" && isObj(r.props)) as (Loose & { props: Loose })[];
  for (const r of arrows) if (r.typeName === "shape") bind(r.id, inlineBindings(r.props));
  for (const r of arrows) if (r.typeName === "binding") bind(r.fromId, r.props.terminal === "start" ? { start: r } : { end: r });
  return bindings;
}

function readFrame(r: Loose, at: Transform & { id: string }, warnings: Set<string>): CanvasFrame {
  const p = isObj(r.props) ? r.props : {};
  const clip = !isObj(r.meta) || r.meta.draughClip !== false;
  const name = looseString(p.name);
  if (name.length > 200) throw Error("A frame title exceeds 200 characters");
  if (at.rotation) warnings.add("Rotated frames were straightened");
  const { id, groupId, parentId, locked, x, y } = at;
  return { id, groupId, parentId, locked, name, x, y, w: requireNumber(p.w), h: requireNumber(p.h), clip: clip && !at.rotation };
}

function readShape(r: Loose, at: Transform & { id: string }, warnings: Set<string>): InkShape[] {
  const { id, groupId, parentId, locked, rotation, x, y } = at;
  const props = inkProps(looseString(r.type), isObj(r.props) ? r.props : {}, isObj(r.meta) ? r.meta : {}, warnings);
  const shape =
    props &&
    toInkShape({ id, groupId, parentId, locked, ...props, seed: seedOf(id), rotation, opacity: requireNumber(r.opacity, 1) });
  if (!shape) {
    warnings.add("Skipped " + looseString(r.type).slice(0, 32));
    return [];
  }
  const center = boundsCenter(inkShapeBounds(shape)),
    adjusted = rotatePoint(center, ORIGIN, rotation);
  return [translateShape(shape, x + adjusted.x - center.x, y + adjusted.y - center.y)];
}

function placeRecord(r: Loose, id: string, within: Transform) {
  const local = rotatePoint(requirePoint(r), ORIGIN, within.rotation);
  return {
    ...within,
    id,
    x: within.x + local.x,
    y: within.y + local.y,
    rotation: within.rotation + requireNumber(r.rotation, 0),
    locked: within.locked || r.isLocked === true,
  };
}

function transformInside(r: Loose, at: Transform & { id: string }, within: Transform, warnings: Set<string>): Transform | null {
  if (r.type === "frame") return { x: at.x, y: at.y, rotation: at.rotation, parentId: at.id };
  if (r.type !== "group") return null;
  if (within.groupId) warnings.add("Nested groups were flattened");
  return { ...at, groupId: within.groupId ?? at.id };
}

function readPages(records: Loose[], prefix: string, warnings: Set<string>): Page[] {
  const { ids, children } = indexShapes(records, prefix);
  const bindings = indexBindings(records, ids);
  const pages = records.filter((r) => r.typeName === "page").sort(byIndex);
  let seen = 0;
  function visit(page: Page, parent: string, within: Transform, depth: number) {
    if (depth > 128) throw Error("Frames or groups are nested too deeply");
    for (const r of (children.get(parent) ?? []).sort(byIndex)) {
      if (++seen > ids.size) throw Error("Invalid .tldr shape hierarchy");
      const at = placeRecord(r, ids.get(looseString(r.id))!, within);
      if (r.type === "frame") page.frames.push(readFrame(r, at, warnings));
      const inside = transformInside(r, at, within, warnings);
      if (inside) visit(page, looseString(r.id), inside, depth + 1);
      else page.ink.push(...readShape(r, at, warnings));
    }
  }
  const result = pages.map((p) => {
    const page: Page = { ink: [], frames: [] };
    visit(page, looseString(p.id), { ...ORIGIN, rotation: 0 }, 0);
    page.ink = bindArrows(page, ids, bindings, warnings);
    return page;
  });
  if (seen !== ids.size) throw Error("Unresolved parents in .tldr file");
  return result;
}

function bindingAnchor(props: Loose, target: SnapTarget, toward: Point): Point {
  const anchor = requirePoint(props.normalizedAnchor ?? { x: 0.5, y: 0.5 });
  const isPrecise = props.isPrecise !== false && (anchor.x !== 0.5 || anchor.y !== 0.5);
  if (isPrecise) return anchor;
  const b = target.bounds;
  const local = rotatePoint(toward, boundsCenter(b), -target.rotation);
  return { x: (local.x - b.x) / (b.w || 1), y: (local.y - b.y) / (b.h || 1) };
}

function bindArrows(
  page: Page,
  ids: ReadonlyMap<string, string>,
  bindings: ReadonlyMap<string, Endpoints>,
  warnings: Set<string>,
): InkShape[] {
  const targets = new Map(snapTargets({ ...page, cards: [] }).map((t) => [t.id, t]));
  function bind(r: Loose | undefined, toward: Point) {
    if (!r || !isObj(r.props)) return;
    const target = targets.get(ids.get(looseString(r.toId)) ?? "");
    if (!target) {
      warnings.add("Some connectors were imported unbound");
      return;
    }
    return { targetId: target.id, targetKind: target.kind, anchor: port(bindingAnchor(r.props, target, toward))! };
  }
  return page.ink.map((s) => {
    const ends = bindings.get(s.id);
    if (!ends || !isLineInk(s)) return s;
    return {
      ...s,
      startBinding: bind(ends.start, lineEnd(s, "end")),
      endBinding: bind(ends.end, lineEnd(s, "start")),
    };
  });
}

export function importTldr(board: Board, json: string, prefix: string) {
  let file: unknown;
  try {
    file = JSON.parse(json);
  } catch {
    throw Error("Invalid JSON in .tldr file");
  }
  if (!isObj(file) || file.tldrawFileFormatVersion !== 1 || !Array.isArray(file.records) || !isObj(file.schema))
    throw Error("Unsupported .tldr file format");
  return importRecords(board, looseObjects(file.records), prefix);
}

export function importRecords(board: Board, records: Loose[], prefix: string, center?: Point) {
  const warnings = new Set<string>();
  const existingIds = new Set([...board.ink, ...board.frames].flatMap((i) => [i.id, i.groupId]));
  if ([...existingIds].some((id) => id?.startsWith(prefix + "-"))) throw Error("Import ID conflict. Please retry.");
  const pages = readPages(records, prefix, warnings);
  const prim = board.primitives ?? [];
  const current = center ? null : unionBoundsOrNull([
    ...board.cards.map((c) => c.frame),
    ...board.frames,
    ...primitiveFrames(prim),
    ...board.ink.map(rotatedShapeBounds),
    ...prim.flatMap((p) => primitiveToInk(p) ?? []).map(rotatedShapeBounds),
  ]);
  const ink = [...board.ink],
    frames = [...board.frames];
  const placed: Bounds[] = [];
  let right = current ? current.x + current.w : undefined;
  for (const page of pages) {
    const bounds = unionBoundsOrNull([...page.frames, ...page.ink.map(rotatedShapeBounds)]);
    if (!bounds) continue;
    const dx = center ? center.x - bounds.w / 2 - bounds.x : right === undefined ? 0 : right + 96 - bounds.x;
    const dy = (center ? center.y - bounds.h / 2 : current?.y ?? placed[0]?.y ?? bounds.y) - bounds.y;
    for (const s of page.ink) ink.push(translateShape(s, dx, dy));
    for (const f of page.frames) frames.push({ ...f, x: f.x + dx, y: f.y + dy });
    placed.push({ ...bounds, x: bounds.x + dx, y: bounds.y + dy });
    right = bounds.x + dx + bounds.w;
  }
  const bounds = unionBoundsOrNull(placed);
  if (!bounds) throw Error("No supported shapes in this file. " + [...warnings].join(". "));
  if (![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite)) throw Error("Invalid canvas bounds");
  if (
    ink.length > MAX_CANVAS_SHAPES ||
    frames.length > MAX_CANVAS_FRAMES ||
    new TextEncoder().encode(JSON.stringify({ ink, frames })).length > MAX_BODY_BYTES
  )
    throw Error("Import would exceed this board’s canvas limits");
  return { next: { ...board, ink, frames }, bounds, warnings: Array.from(warnings) };
}
