import type { CanvasFrame, InkShape } from "../types";
import { SNAP_ANCHORS } from "../../../src/domain/board-values";
import type { Point } from "../../../src/domain/geo";
import { seedOf } from "./agentCanvas";
import { isObj, type Loose } from "./loose";
import { translateShape } from "./translateSelection";
import { boundsCenter, rotatePoint } from "./planeGeometry";
import { inkShapeBounds } from "./inkShapeBounds";
import { isLineInk, lineEnd } from "./lineBindings";
import { snapTargets, type SnapTarget } from "./snapTargets";
import { toInkShape } from "./server-sync/inkDecode";
import { ORIGIN, looseString, byIndex, requireNumber, requirePoint } from "./tldrImportFields";
import { inkProps } from "./tldrImportShapes";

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

export function readPages(records: Loose[], prefix: string, warnings: Set<string>): Page[] {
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
