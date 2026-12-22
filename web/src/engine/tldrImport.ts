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
import { isLineInk, lineEnd, snapTargets } from "./snap";
import { TLDRAW_COLORS } from "./tldrawColors";
import { isFiniteNumber, optionalString, readString, toArray } from "./server-sync/wireFields";
import { toInkShape } from "./server-sync/wireDecode";

const origin = { x: 0, y: 0 };
const list = (v: unknown): Loose[] => toArray(v).filter(isObj);
const str = (v: unknown) => readString(v, "");
const byIndex = (a: Loose, b: Loose) => (str(a.index) < str(b.index) ? -1 : str(a.index) > str(b.index) ? 1 : 0);
const palette = new Map(Object.entries(TLDRAW_COLORS));
const color = (v: unknown) => palette.get(str(v));

function number(v: unknown, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (!isFiniteNumber(v)) throw Error("Invalid coordinates in .tldr file");
  return v;
}

function point(v: unknown): Point {
  if (!isObj(v)) throw Error("Invalid point in .tldr file");
  return { x: number(v.x), y: number(v.y) };
}

// IEEE 754 binary16, including subnormals. Avoid requiring DataView.getFloat16 on older webviews.
function half(bits: number): number {
  const e = (bits >> 10) & 31;
  const m = bits & 1023;
  return (bits & 32768 ? -1 : 1) * (e === 31 ? NaN : e === 0 ? m * 2 ** -24 : (1024 + m) * 2 ** (e - 25));
}

/** v5 paths contain an initial float32 vertex followed by pairs or triples of float16 deltas. */
function strokePoints(segment: Loose): InkPoint[] {
  if (Array.isArray(segment.points))
    return list(segment.points).map((p) => [number(p.x), number(p.y), number(p.z, 0.5)]);
  const delta = optionalString(segment.path) !== undefined;
  const dim = segment.dim === 2 ? 2 : 3;
  const bytes = Uint8Array.from(atob(str(segment.path ?? segment.points)), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const points: InkPoint[] = [];
  const values = [0, 0, 0.5];
  let cursor = 0;
  while (cursor < bytes.length) {
    const first = delta && cursor === 0;
    for (let i = 0; i < dim; i++) {
      values[i] = number(
        first ? view.getFloat32(cursor, true) : (delta ? values[i]! : 0) + half(view.getUint16(cursor, true)),
      );
      cursor += first ? 4 : 2;
    }
    points.push([values[0]!, values[1]!, values[2]!]);
  }
  return points;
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
    const text = str(node.text);
    if (text) {
      const flags: Loose = {};
      for (const mark of list(node.marks)) {
        const key = str(mark.type);
        if (["bold", "italic", "strike", "underline", "code"].includes(key)) flags[key] = true;
        else warnings.add("Some text formatting was simplified");
      }
      append({ text, ...flags });
    }
    const ordered = node.type === "orderedList";
    const isList = ordered || node.type === "bulletList" || node.type === "taskList";
    const start = isObj(node.attrs) && isFiniteNumber(node.attrs.start) ? node.attrs.start : 1;
    list(node.content).forEach((child, i) => {
      if (i && (isList || ["paragraph", "heading", "codeBlock", "bulletList", "orderedList", "taskList"].includes(str(child.type))))
        append({ text: "\n" + indent });
      if (isList) {
        const checked = isObj(child.attrs) && child.attrs.checked === true;
        const marker = ordered ? `${start + i}. ` : node.type === "taskList" ? (checked ? "☑ " : "☐ ") : "• ";
        append({ text: marker });
      }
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

const isHex = (v: unknown) => /^#[a-f0-9]{6}$/i.test(str(v));

const WIDTHS = new Map([["s", 2], ["l", 7], ["xl", 12]]);
const FONT_SIZES = new Map([["s", 18], ["l", 36], ["xl", 44]]);

/** One native shape as it is read: its props and meta, plus the ink values every kind derives from them. */
interface Native {
  readonly type: string;
  readonly p: Loose;
  readonly meta: Loose;
  readonly warnings: Set<string>;
  readonly scale: number;
  /** Stroke width of the native size name, scaled. */
  readonly width: number;
  readonly strokeWidth: number;
  readonly fontSize: number;
  readonly inkColor: unknown;
}

function readNative(type: string, p: Loose, meta: Loose, warnings: Set<string>): Native {
  const scale = number(p.scale, 1);
  const size = str(p.size);
  const width = (WIDTHS.get(size) ?? 4) * scale;
  // Draugh's own color only holds while tldraw still shows the palette color it was exported as.
  const keepsColor = meta.draughPalette === p.color && isHex(meta.draughColor);
  return {
    type,
    p,
    meta,
    warnings,
    scale,
    width,
    strokeWidth: number(meta.draughStrokeWidth, width),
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
  const sx = number(p.scaleX, 1),
    sy = number(p.scaleY, 1);
  const points = list(p.segments)
    .flatMap(strokePoints)
    .map(([x, y, z]) => [x * sx, y * sy, z]);
  if (!points.length) return null;
  const highlighter = type === "highlight";
  return {
    kind: "stroke",
    points,
    color: inkColor,
    highlighter,
    size: number(meta.draughSize, highlighter ? fontSize * 1.12 : width),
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
  const text = richText.length ? richText.map((run) => run.text).join("") : str(p.text);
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
  const w = number(p.w);
  const grow = number(p.growY, 0);
  return { ...base, kind, x1: 0, y1: 0, x2: w, y2: number(p.h) + grow };
}

function readNote(native: Native): Loose {
  const { p, meta, scale } = native;
  const base = readRough(native);
  warnMirrored(native);
  const w = 200 * scale;
  const grow = number(p.growY, 0);
  const h = grow ? w + grow * scale : w * number(meta.draughNoteRatio, 1);
  return { ...base, kind: "note", x1: 0, y1: 0, x2: w, y2: h };
}

function readLine(native: Native): Loose | null {
  const { p, meta } = native;
  const base = readRough(native);
  if (!isObj(p.points)) return null;
  const pts = Object.values(p.points).filter(isObj).sort(byIndex).map(point);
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

/** An arrow end's own point, or `bound` while a binding places it. */
const arrowEnd = (end: unknown, bound: Point) => (isObj(end) && end.type === "binding" ? bound : point(end));

function arrowCurve(a: Point, b: Point, bend: number): Point | undefined {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const k = (bend * 2) / (Math.hypot(dx, dy) || 1);
  return k ? { x: (b.x + a.x) / 2 - dy * k, y: (b.y + a.y) / 2 + dx * k } : undefined;
}

function readArrow(native: Native): Loose {
  const { p, meta } = native;
  const base = readRough(native);
  const waypoints = list(meta.draughWaypoints).map(point);
  if (waypoints.length > 4096) throw Error("An arrow has more than 4,096 interior points");
  const a = arrowEnd(p.start, origin),
    b = arrowEnd(p.end, { x: 120, y: 0 });
  const curve = arrowCurve(a, b, number(p.bend, 0));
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

/** Older arrows kept each binding inside the endpoint instead of a separate record. */
function inlineBindings(props: Loose): Endpoints {
  const ends: Endpoints = {};
  for (const end of ["start", "end"] as const) {
    const terminal = props[end];
    if (isObj(terminal) && terminal.type === "binding") ends[end] = { toId: terminal.boundShapeId, props: terminal };
  }
  return ends;
}

/** Every shape's new id, and its children in file order. */
function indexShapes(records: Loose[], prefix: string) {
  const ids = new Map<string, string>();
  const children = new Map<string, Loose[]>();
  for (const r of records) {
    if (r.typeName !== "shape") continue;
    const id = str(r.id);
    if (!id || ids.has(id)) throw Error("Missing or duplicate .tldr shape ID");
    ids.set(id, prefix + "-" + ids.size);
    const parent = str(r.parentId);
    const siblings = children.get(parent) ?? [];
    siblings.push(r);
    children.set(parent, siblings);
  }
  return { ids, children };
}

/** Every bound arrow's endpoints by its new id. A separate binding record wins over an inline one. */
function indexBindings(records: Loose[], ids: ReadonlyMap<string, string>): Map<string, Endpoints> {
  const bindings = new Map<string, Endpoints>();
  const bind = (id: unknown, ends: Endpoints) => {
    const from = ids.get(str(id));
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
  const name = str(p.name);
  if (name.length > 200) throw Error("A frame title exceeds 200 characters");
  if (at.rotation) warnings.add("Rotated frames were straightened");
  const { id, groupId, parentId, locked, x, y } = at;
  return { id, groupId, parentId, locked, name, x, y, w: number(p.w), h: number(p.h), clip: clip && !at.rotation };
}

function readShape(r: Loose, at: Transform & { id: string }, warnings: Set<string>): InkShape | null {
  const { id, groupId, parentId, locked, rotation, x, y } = at;
  const props = inkProps(str(r.type), isObj(r.props) ? r.props : {}, isObj(r.meta) ? r.meta : {}, warnings);
  const shape =
    props &&
    toInkShape({ id, groupId, parentId, locked, ...props, seed: seedOf(id), rotation, opacity: number(r.opacity, 1) });
  if (!shape) {
    warnings.add("Skipped " + str(r.type).slice(0, 32));
    return null;
  }
  // tldraw rotates around the record's origin. Draugh rotates around the bounds center.
  const center = boundsCenter(inkShapeBounds(shape)),
    adjusted = rotatePoint(center, origin, rotation);
  return translateShape(shape, x + adjusted.x - center.x, y + adjusted.y - center.y);
}

function readPages(records: Loose[], prefix: string, warnings: Set<string>): Page[] {
  const { ids, children } = indexShapes(records, prefix);
  const bindings = indexBindings(records, ids);
  const pages = records.filter((r) => r.typeName === "page").sort(byIndex);
  let seen = 0;
  function visit(page: Page, parent: string, transform: Transform, depth: number) {
    if (depth > 128) throw Error("Frames or groups are nested too deeply");
    for (const r of (children.get(parent) ?? []).sort(byIndex)) {
      if (++seen > ids.size) throw Error("Invalid .tldr shape hierarchy");
      const id = ids.get(str(r.id))!;
      const local = rotatePoint(point(r), origin, transform.rotation);
      const at = {
        ...transform,
        id,
        x: transform.x + local.x,
        y: transform.y + local.y,
        rotation: transform.rotation + number(r.rotation, 0),
        locked: transform.locked || r.isLocked === true,
      };
      if (r.type === "group") {
        if (transform.groupId) warnings.add("Nested groups were flattened");
        visit(page, str(r.id), { ...at, groupId: transform.groupId ?? id }, depth + 1);
      } else if (r.type === "frame") {
        page.frames.push(readFrame(r, at, warnings));
        visit(page, str(r.id), { x: at.x, y: at.y, rotation: at.rotation, parentId: id }, depth + 1);
      } else {
        const shape = readShape(r, at, warnings);
        if (shape) page.ink.push(shape);
      }
    }
  }
  const result = pages.map((p) => {
    const page: Page = { ink: [], frames: [] };
    visit(page, str(p.id), { ...origin, rotation: 0 }, 0);
    page.ink = bindArrows(page, ids, bindings, warnings);
    return page;
  });
  if (seen !== ids.size) throw Error("Unresolved parents in .tldr file");
  return result;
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
    const target = targets.get(ids.get(str(r.toId)) ?? "");
    if (!target) {
      warnings.add("Some connectors were imported unbound");
      return;
    }
    let anchor = point(r.props.normalizedAnchor ?? { x: 0.5, y: 0.5 });
    // A center binding is automatic. Face the opposite endpoint in the target's local axes.
    if (r.props.isPrecise === false || (anchor.x === 0.5 && anchor.y === 0.5)) {
      const b = target.bounds;
      const local = rotatePoint(toward, boundsCenter(b), -target.rotation);
      anchor = { x: (local.x - b.x) / (b.w || 1), y: (local.y - b.y) / (b.h || 1) };
    }
    return { targetId: target.id, targetKind: target.kind, anchor: port(anchor)! };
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

/** Append pages side-by-side to the right of the board. No existing shape or ID is replaced. */
export function importTldr(board: Board, json: string, prefix: string) {
  let file: unknown;
  try {
    file = JSON.parse(json);
  } catch {
    throw Error("Invalid JSON in .tldr file");
  }
  if (!isObj(file) || file.tldrawFileFormatVersion !== 1 || !Array.isArray(file.records) || !isObj(file.schema))
    throw Error("Unsupported .tldr file format");
  return importRecords(board, list(file.records), prefix);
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
