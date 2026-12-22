import { MAX_BODY_BYTES, MAX_CANVAS_FRAMES, MAX_CANVAS_SHAPES } from "../../../src/domain/limits";
import type { Board } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { primitiveFrames, primitiveToInk } from "./agentCanvas";
import { unionBoundsOrNull } from "./planeGeometry";
import { isObj, type Loose } from "./loose";
import { translateShape } from "./translateSelection";
import { rotatedShapeBounds } from "./inkShapeBounds";
import { looseObjects } from "./tldrImportFields";
import { readPages } from "./tldrImportPages";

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
