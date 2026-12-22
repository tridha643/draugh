import type { AgentPrimitive, Board, Mark, MarkTargetRef } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { edgeGeometry } from "./edgeGeometry";
import { noteAnchor, noteSizeOf } from "./notePlacement";
import { pointInPolygon, boundsIntersect, EMPTY_BOUNDS } from "./planeGeometry";
import { isLineShape } from "./rigShapes";
import { lineEndpoints } from "./lineHandles";
import { inkShapeBounds } from "./inkShapeBounds";
import { noteKey, markRef } from "./notes";

export type TargetLookup = (ref: MarkTargetRef) => Bounds | null;

export type TargetBoard = Pick<Board, "cards" | "ink" | "frames" | "edges"> & { readonly primitives?: readonly AgentPrimitive[] };

export const primitiveBounds = (p: Pick<AgentPrimitive, "x" | "y" | "w" | "h">): Bounds => ({
  x: Math.min(p.x, p.x + p.w),
  y: Math.min(p.y, p.y + p.h),
  w: Math.abs(p.w),
  h: Math.abs(p.h),
});

function boundsById<T extends { readonly id: string }>(
  items: readonly T[],
  bounds: (item: T) => Bounds | null,
): (id: string) => Bounds | null {
  let index: Map<string, T> | undefined;
  const cache = new Map<string, Bounds>();
  return (id) => {
    const prior = cache.get(id);
    if (prior) return prior;
    if (!index) {
      index = new Map();
      for (const item of items) index.set(item.id, item);
    }
    const item = index.get(id);
    const box = item ? bounds(item) : null;
    if (box) cache.set(id, box);
    return box;
  };
}

export function targetLookup(board: TargetBoard): TargetLookup {
  const card = boundsById(board.cards, (c) => c.frame);
  const targets = {
    card,
    frame: boundsById(board.frames, ({ x, y, w, h }) => ({ x, y, w, h })),
    primitive: boundsById(board.primitives ?? [], primitiveBounds),
    shape: boundsById(board.ink, (s) =>
      isLineShape(s) && s.kind === "arrow" ? { ...EMPTY_BOUNDS, ...lineEndpoints(s).end } : inkShapeBounds(s),
    ),
    edge: boundsById(board.edges, (e) => {
      const from = card(e.from);
      const to = card(e.to);
      return from && to ? { ...EMPTY_BOUNDS, ...edgeGeometry(from, to, e).mid } : null;
    }),
  };
  return (ref) => targets[ref.kind](ref.id);
}

export function noteTargetBounds(mark: Pick<Mark, "cardId" | "targetRef">, targets: TargetLookup): Bounds | null {
  const ref = markRef(mark);
  return ref ? targets(ref) : null;
}

export function notePosition(mark: Pick<Mark, "cardId" | "targetRef" | "note">, targets: TargetLookup): Point | null {
  if (!mark.note) return null;
  const box = noteTargetBounds(mark, targets);
  return box ? noteAnchor(box, mark.note) : { x: mark.note.dx, y: mark.note.dy };
}

export function openNoteBoxes(marks: readonly Mark[], targets: TargetLookup): { readonly key: string; readonly box: Bounds }[] {
  return marks.flatMap((m) => {
    const at = m.status === "resolved" ? null : notePosition(m, targets);
    return at ? [{ key: noteKey(m), box: { ...at, ...noteSizeOf(m.note) } }] : [];
  });
}

export function notesInRect(notes: ReturnType<typeof openNoteBoxes>, rect: Bounds): string[] {
  const keys: string[] = [];
  for (const note of notes) if (boundsIntersect(note.box, rect)) keys.push(note.key);
  return keys;
}

export function notesInLasso(marks: readonly Mark[], targets: TargetLookup, poly: readonly Point[]): string[] {
  if (poly.length < 3) return [];
  return openNoteBoxes(marks, targets).flatMap((n) => (pointInPolygon({ x: n.box.x + n.box.w / 2, y: n.box.y + n.box.h / 2 }, poly) ? [n.key] : []));
}
