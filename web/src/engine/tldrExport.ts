import type { Board, CanvasFrame } from "../types";
import { primitiveFrames, primitiveToInk } from "./agentCanvas";
import type { Loose } from "./loose";
import { fractionalIndexKey, relativeTo, type RoughShape, writeInk } from "./tldrExportShapes";

// why: draw and highlight stay on their point-array versions, which the receiving editor migrates to its compact pen encoding.
const TLDRAW_5_7_RECORD_VERSIONS = {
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
      index: fractionalIndexKey(records.length),
      isLocked: false,
      rotation: 0,
      opacity: 1,
      props: {},
      meta: {},
    });
    return id;
  };
}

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
      ...relativeTo(item, parent ?? { x: 0, y: 0 }),
      id: ids.get(s.id),
      typeName: "shape",
      index: fractionalIndexKey(records.length),
      parentId,
      isLocked: s.locked ?? false,
    });
    if ("kind" in s && (s.kind === "line" || s.kind === "arrow")) writeBindings(s, ids, records, warnings);
  }
  return {
    json: JSON.stringify({ tldrawFileFormatVersion: 1, schema: { schemaVersion: 2, sequences: TLDRAW_5_7_RECORD_VERSIONS }, records }),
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
