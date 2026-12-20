import type { Board, CanvasFrame, InkShape, Point, RichTextRun } from "../types";
import { primitiveFrames, primitiveToInk } from "./agentCanvas";
import type { Loose } from "./loose";
import { boundsCenter, linePolyline, lineRouting, rotatePoint, shapeBounds, strokeStyleOf } from "./rigging";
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

function writeInk(s: InkShape, warnings: Set<string>) {
  const b = shapeBounds(s);
  const visibleColor = s.kind === "text" ? (s.labelColor ?? s.color) : s.color;
  const color = paletteName(visibleColor);
  const size =
    (s.strokeWidth ?? 4) <= 2 ? "s" : (s.strokeWidth ?? 4) <= 4 ? "m" : (s.strokeWidth ?? 4) <= 7 ? "l" : "xl";
  const base = { color, size, scale: 1 };
  const meta: Loose = { draughColor: visibleColor, draughPalette: color, draughStrokeWidth: s.strokeWidth };
  function record(type: string, props: Loose) {
    const at = rotatePoint(b, boundsCenter(b), s.rotation ?? 0);
    return {
      type,
      props,
      meta,
      x: at.x,
      y: at.y,
      rotation: s.rotation ?? 0,
      opacity: Math.max(0, Math.min(1, s.opacity ?? 1)),
    };
  }
  if (s.kind === "stroke") {
    const points = s.points.map(([x, y, z]) => ({ x: x - b.x, y: y - b.y, z }));
    const defaultWeight = s.highlighter
      ? { s: 18, m: 24, l: 36, xl: 44 }[size] * 1.12
      : { s: 2, m: 3.5, l: 5, xl: 10 }[size];
    const pen = {
      ...base,
      scale: Math.max(0.1, (s.size * (s.strokeWidth ?? 4)) / 4) / defaultWeight,
      segments: [{ type: "free", points }],
      isComplete: true,
      isPen: points.some((p) => p.z !== 0.5),
    };
    meta.draughSize = s.size;
    return s.highlighter
      ? record("highlight", pen)
      : record("draw", { ...pen, dash: "draw", fill: "none", isClosed: false });
  }
  const richText = documentText(s.kind === "text" ? s.text : (s.label ?? ""), s.richText);
  const font = s.fontFamily === "excalidraw" || s.fontFamily === "tldraw" || !s.fontFamily ? "draw" : s.fontFamily;
  if (s.fontFamily === "excalidraw" || (!s.fontFamily && s.kind === "text")) meta.draughFont = "excalidraw";
  if (s.kind === "text") {
    return record("text", {
      ...base,
      font,
      richText,
      w: Math.max(1, b.w),
      size: "m",
      scale: Math.max(1, s.size) / 24,
      autoSize: s.autoSize ?? true,
      textAlign: s.align ?? "start",
    });
  }
  const labelColor = paletteName(s.labelColor ?? (s.fillStyle === "fill" ? "#ffffff" : s.color));
  if (s.labelColor) {
    meta.draughLabelColor = s.labelColor;
    meta.draughLabelPalette = labelColor;
  }
  if (s.autoSize) meta.draughAutoSize = true;
  const label = { font, richText, labelColor };
  const align = { align: s.align ?? "middle", verticalAlign: s.verticalAlign ?? "middle" };
  const style = strokeStyleOf(s);
  if (style === "flow") {
    meta.draughFlow = true;
    warnings.add("Flow arrows appear dashed in tldraw");
  }
  const dash = style === "smooth" ? "solid" : style === "sketchy" ? "draw" : style === "flow" ? "dashed" : style;
  const fill = s.fillStyle === "hachure" || s.fillStyle === "cross-hatch" ? "pattern" : (s.fillStyle ?? "none");
  const start = { x: s.x1, y: s.y1 },
    end = { x: s.x2, y: s.y2 };
  if (s.kind === "line") {
    const route = lineRouting(s);
    const pts = route === "elbow" || !s.waypoints?.length ? linePolyline(s) : [start, ...s.waypoints, end];
    if ((s.arrowheadStart && s.arrowheadStart !== "none") || (s.arrowheadEnd && s.arrowheadEnd !== "none")) {
      meta.draughLineStart = s.arrowheadStart;
      meta.draughLineEnd = s.arrowheadEnd;
      warnings.add("Line markers are only visible in Draugh");
    }
    if (s.label || s.richText?.length) {
      meta.draughLineLabel = richText;
      warnings.add("Line labels are only visible in Draugh");
    }
    const points = Object.fromEntries(
      pts.map((pt, i) => {
        const key = indexKey(i);
        return [key, { id: key, index: key, ...relative(pt, b) }];
      }),
    );
    return record("line", {
      ...base,
      dash,
      points,
      spline: route === "curved" && s.waypoints?.length ? "cubic" : "line",
    });
  }
  if (s.kind === "arrow") {
    const dx = s.x2 - s.x1,
      dy = s.y2 - s.y1;
    const bend =
      s.curve && lineRouting(s) === "curved"
        ? ((s.curve.y - s.y1) * dx - (s.curve.x - s.x1) * dy) / (2 * (Math.hypot(dx, dy) || 1))
        : 0;
    if (s.waypoints?.length) {
      meta.draughWaypoints = s.waypoints.map((p) => relative(p, b));
      meta.draughSpline = s.spline;
      warnings.add("Intermediate arrow vertices are only visible in Draugh");
    }
    return record("arrow", {
      ...base,
      ...label,
      dash,
      fill,
      start: relative(start, b),
      end: relative(end, b),
      kind: s.routing === "elbow" ? "elbow" : "arc",
      bend,
      elbowMidPoint: 0.5,
      labelPosition: 0.5,
      arrowheadStart: s.arrowheadStart ?? "none",
      arrowheadEnd: s.arrowheadEnd ?? "arrow",
    });
  }
  if (s.kind === "note") {
    const scale = Math.max(1, b.w) / 200;
    if (b.h < b.w) {
      meta.draughNoteRatio = b.h / b.w;
      warnings.add("Wide notes appear square in tldraw");
    }
    return record("note", {
      ...base,
      ...label,
      ...align,
      url: "",
      scale,
      growY: Math.max(0, b.h / scale - 200),
      fontSizeAdjustment: 1,
      textLastEditedBy: null,
    });
  }
  return record("geo", {
    ...base,
    ...label,
    ...align,
    geo: s.kind === "rect" ? "rectangle" : s.kind,
    w: Math.max(1, b.w),
    h: Math.max(1, b.h),
    dash,
    fill,
    growY: 0,
    url: "",
    flipX: false,
    flipY: false,
  });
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
  const groups = new Map<string, string>();
  for (const s of [...frames, ...ink]) {
    const parent = s.parentId ? frameById.get(s.parentId) : undefined;
    let parentId = parent ? ids.get(parent.id)! : page;
    if (s.groupId) {
      const key = JSON.stringify([parentId, s.groupId]);
      if (!groups.has(key)) {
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
      }
      parentId = groups.get(key)!;
    }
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
    if (!("kind" in s) || (s.kind !== "line" && s.kind !== "arrow")) continue;
    for (const terminal of ["start", "end"] as const) {
      const binding = s[terminal === "start" ? "startBinding" : "endBinding"];
      if (!binding) continue;
      const toId = ids.get(binding.targetId);
      if (!toId || binding.targetKind === "card" || s.kind === "line") {
        warnings.add("Some connectors are exported unbound");
        continue;
      }
      const a = binding.anchor;
      const normalizedAnchor = {
        x: a.includes("w") ? 0 : a.includes("e") ? 1 : 0.5,
        y: a.includes("n") ? 0 : a.includes("s") ? 1 : 0.5,
      };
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
