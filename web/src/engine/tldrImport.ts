import { MAX_BODY_BYTES, MAX_CANVAS_FRAMES, MAX_CANVAS_SHAPES } from "../../../src/domain/limits";
import {
  SNAP_ANCHORS,
  type Board,
  type Bounds,
  type CanvasFrame,
  type InkPoint,
  type InkShape,
  type Point,
  type RichTextRun,
} from "../types";
import { primitiveFrames, primitiveToInk, seedOf } from "./agentCanvas";
import { unionBounds } from "./camera";
import { isObj, type Loose } from "./loose";
import { boundsCenter, rotatedShapeBounds, rotatePoint, shapeBounds, translateShape } from "./rigging";
import { isLineInk, lineEnd, snapTargets } from "./snap";
import { TLDRAW_COLORS } from "./tldrawColors";
import { isFiniteNumber, optionalString, readString, toArray, toInkShape } from "./wireDecode";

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

function inkProps(type: string, p: Loose, meta: Loose, warnings: Set<string>): Loose | null {
  if (!["draw", "highlight", "geo", "note", "text", "arrow", "line"].includes(type)) return null;
  const width = p.size === "s" ? 2 : p.size === "l" ? 7 : p.size === "xl" ? 12 : 4;
  const scale = number(p.scale, 1);
  const strokeWidth = number(meta.draughStrokeWidth, width * scale);
  const inkColor =
    meta.draughPalette === p.color && /^#[a-f0-9]{6}$/i.test(str(meta.draughColor))
      ? meta.draughColor
      : (color(p.color) ?? TLDRAW_COLORS.black);
  const fontSize = (p.size === "s" ? 18 : p.size === "l" ? 36 : p.size === "xl" ? 44 : 24) * scale;
  if (type === "draw" || type === "highlight") {
    const sx = number(p.scaleX, 1),
      sy = number(p.scaleY, 1);
    const points = list(p.segments)
      .flatMap(strokePoints)
      .map(([x, y, z]) => [x * sx, y * sy, z]);
    if (!points.length) return null;
    return {
      kind: "stroke",
      points,
      color: inkColor,
      highlighter: type === "highlight",
      size: number(meta.draughSize, type === "highlight" ? fontSize * 1.12 : width * scale),
      strokeWidth: meta.draughStrokeWidth === undefined ? undefined : strokeWidth,
    };
  }

  const richText = readText(p.richText ?? meta.draughLineLabel, warnings);
  const text = richText.length ? richText.map((run) => run.text).join("") : str(p.text);
  if (text.length > (type === "text" ? 8000 : 500)) throw Error("A text or label exceeds Draugh’s character limit");
  const fontFamily =
    p.font === "draw" || !p.font ? (meta.draughFont === "excalidraw" ? "excalidraw" : "tldraw") : p.font;
  const label = {
    color: inkColor,
    labelColor:
      (type === "line" || p.labelColor === meta.draughLabelPalette) &&
      /^#[a-f0-9]{6}$/i.test(str(meta.draughLabelColor))
        ? meta.draughLabelColor
        : color(p.labelColor),
    autoSize: meta.draughAutoSize === true ? true : undefined,
    fontFamily,
    align: p.align ?? p.textAlign,
    verticalAlign: p.verticalAlign,
    richText: richText.length ? richText : undefined,
  };
  if (type === "text") {
    const size = fontSize;
    return { ...label, kind: "text", text, x: 0, y: size, size, autoSize: p.autoSize };
  }
  const dash = p.dash === "dashed" && meta.draughFlow === true ? "flow" : p.dash;
  const base = {
    ...label,
    label: text || undefined,
    strokeWidth,
    strokeStyle: dash === "draw" ? "sketchy" : dash === "solid" ? "smooth" : dash,
    fillStyle: p.fill,
  };
  if (type === "geo" || type === "note") {
    const kind = type === "note" ? "note" : p.geo === "rectangle" ? "rect" : p.geo;
    if (kind === "arrow" || kind === "line") return null;
    if (p.flipX || p.flipY) warnings.add("Mirrored shapes use their original orientation");
    const w = type === "note" ? 200 * scale : number(p.w);
    const grow = number(p.growY, 0);
    const h = type === "note" ? (grow ? w + grow * scale : w * number(meta.draughNoteRatio, 1)) : number(p.h) + grow;
    return { ...base, kind, x1: 0, y1: 0, x2: w, y2: h };
  }
  if (type === "line" && isObj(p.points)) {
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
  if (type === "arrow") {
    const waypoints = list(meta.draughWaypoints).map(point);
    if (waypoints.length > 4096) throw Error("An arrow has more than 4,096 interior points");
    const a = isObj(p.start) && p.start.type === "binding" ? origin : point(p.start),
      b = isObj(p.end) && p.end.type === "binding" ? { x: 120, y: 0 } : point(p.end);
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const k = (number(p.bend, 0) * 2) / (Math.hypot(dx, dy) || 1);
    const curve = k ? { x: (b.x + a.x) / 2 - dy * k, y: (b.y + a.y) / 2 + dx * k } : undefined;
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
      routing: p.kind === "elbow" ? "elbow" : curve ? "curved" : "straight",
    };
  }
  return null;
}

function port(anchor: Point) {
  const angle = Math.atan2(anchor.y - 0.5, anchor.x - 0.5);
  return SNAP_ANCHORS[(Math.round((angle * 4) / Math.PI) + 10) % 8];
}

type Transform = Point & { rotation: number; parentId?: string; groupId?: string; locked?: boolean };
type Page = { ink: InkShape[]; frames: CanvasFrame[] };
function readPages(records: Loose[], prefix: string, warnings: Set<string>): Page[] {
  const ids = new Map<string, string>();
  const children = new Map<string, Loose[]>();
  const bindings = new Map<string, { start?: Loose; end?: Loose }>();
  const pages = records.filter((r) => r.typeName === "page").sort(byIndex);
  for (const r of records) {
    if (r.typeName !== "shape") continue;
    const id = str(r.id);
    if (!id || ids.has(id)) throw Error("Missing or duplicate .tldr shape ID");
    ids.set(id, prefix + "-" + ids.size);
    const parent = str(r.parentId);
    const siblings = children.get(parent) ?? [];
    siblings.push(r);
    children.set(parent, siblings);
    // Older arrows kept each binding inside the endpoint instead of a separate record.
    if (r.type === "arrow" && isObj(r.props)) {
      for (const end of ["start", "end"] as const) {
        const terminal = r.props[end];
        if (!isObj(terminal) || terminal.type !== "binding") continue;
        const from = ids.get(id)!;
        const endpoints = bindings.get(from) ?? {};
        endpoints[end] = { toId: terminal.boundShapeId, props: terminal };
        bindings.set(from, endpoints);
      }
    }
  }
  for (const r of records) {
    if (r.typeName !== "binding" || r.type !== "arrow" || !isObj(r.props)) continue;
    const from = ids.get(str(r.fromId));
    if (!from) continue;
    const endpoints = bindings.get(from) ?? {};
    endpoints[r.props.terminal === "start" ? "start" : "end"] = r;
    bindings.set(from, endpoints);
  }
  let seen = 0;
  function visit(page: Page, parent: string, transform: Transform, depth: number) {
    if (depth > 128) throw Error("Frames or groups are nested too deeply");
    for (const r of (children.get(parent) ?? []).sort(byIndex)) {
      if (++seen > ids.size) throw Error("Invalid .tldr shape hierarchy");
      const id = ids.get(str(r.id))!;
      const p = isObj(r.props) ? r.props : {},
        meta = isObj(r.meta) ? r.meta : {};
      const local = rotatePoint(point(r), origin, transform.rotation);
      const x = transform.x + local.x,
        y = transform.y + local.y,
        rotation = transform.rotation + number(r.rotation, 0);
      const locked = transform.locked || r.isLocked === true;
      const membership = { id, groupId: transform.groupId, parentId: transform.parentId, locked };
      if (r.type === "group") {
        if (transform.groupId) warnings.add("Nested groups were flattened");
        visit(
          page,
          str(r.id),
          { x, y, rotation, locked, parentId: transform.parentId, groupId: transform.groupId ?? id },
          depth + 1,
        );
        continue;
      }
      if (r.type === "frame") {
        const name = str(p.name);
        if (name.length > 200) throw Error("A frame title exceeds 200 characters");
        if (rotation) warnings.add("Rotated frames were straightened");
        page.frames.push({
          ...membership,
          name,
          x,
          y,
          w: number(p.w),
          h: number(p.h),
          clip: meta.draughClip !== false && !rotation,
        });
        visit(page, str(r.id), { x, y, rotation, parentId: id }, depth + 1);
        continue;
      }
      const props = inkProps(str(r.type), p, meta, warnings);
      const shape =
        props &&
        toInkShape({
          ...membership,
          ...props,
          seed: seedOf(id),
          rotation,
          opacity: number(r.opacity, 1),
        });
      if (!shape) {
        warnings.add("Skipped " + str(r.type).slice(0, 32));
        continue;
      }
      // tldraw rotates around the record's origin. Draugh rotates around the bounds center.
      const center = boundsCenter(shapeBounds(shape)),
        adjusted = rotatePoint(center, origin, rotation);
      page.ink.push(translateShape(shape, x + adjusted.x - center.x, y + adjusted.y - center.y));
    }
  }
  const result = pages.map((p) => {
    const page: Page = { ink: [], frames: [] };
    visit(page, str(p.id), { ...origin, rotation: 0 }, 0);
    const targets = new Map(snapTargets({ ...page, cards: [] }).map((t) => [t.id, t]));
    page.ink = page.ink.map((s) => {
      const ends = bindings.get(s.id);
      if (!ends || !isLineInk(s)) return s;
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
      return {
        ...s,
        startBinding: bind(ends.start, lineEnd(s, "end")),
        endBinding: bind(ends.end, lineEnd(s, "start")),
      };
    });
    return page;
  });
  if (seen !== ids.size) throw Error("Unresolved parents in .tldr file");
  return result;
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
  const current = center ? null : unionBounds([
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
    const bounds = unionBounds([...page.frames, ...page.ink.map(rotatedShapeBounds)]);
    if (!bounds) continue;
    const dx = center ? center.x - bounds.w / 2 - bounds.x : right === undefined ? 0 : right + 96 - bounds.x;
    const dy = (center ? center.y - bounds.h / 2 : current?.y ?? placed[0]?.y ?? bounds.y) - bounds.y;
    for (const s of page.ink) ink.push(translateShape(s, dx, dy));
    for (const f of page.frames) frames.push({ ...f, x: f.x + dx, y: f.y + dy });
    placed.push({ ...bounds, x: bounds.x + dx, y: bounds.y + dy });
    right = bounds.x + dx + bounds.w;
  }
  const bounds = unionBounds(placed);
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
