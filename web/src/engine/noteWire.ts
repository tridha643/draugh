import type { Mark, MarkElement, MarkNoteData, MarkTargetRef } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { noteAnchor, type NoteSize } from "./notePlacement";
import { markRef } from "./notes";

const LEGACY_DX = 32;

export const noteSizeField = (size: NoteSize | null): { w?: number; h?: number } => (size ? { w: size.w, h: size.h } : {});

export const noteSizeWire = (note: Pick<MarkNoteData, "w" | "h">): NoteSize | null =>
  note.w === undefined || note.h === undefined ? null : { w: note.w, h: note.h };

export interface NoteWireTarget {
  readonly cardId: string | null;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly element?: MarkElement;
  readonly ref?: MarkTargetRef;
}

export function noteWire(mark: Pick<Mark, "cardId" | "targetRef" | "note" | "element">, box: Bounds | null): { anchor: Point; target: NoteWireTarget } {
  const note = mark.note ?? { dx: 0, dy: 0 };
  const ref = markRef(mark);
  if (ref && box) {
    const element = mark.element ? { element: mark.element } : {};
    const pin = ref.kind === "card" ? { cardId: ref.id } : { cardId: null, ref };
    return { anchor: noteAnchor(box, note), target: { x: box.x, y: box.y, w: box.w, h: box.h, ...element, ...pin } };
  }
  const anchor = { x: note.dx, y: note.dy };
  return { anchor, target: { cardId: null, ...anchor, w: 0, h: 0 } };
}

export function noteOffsetFromWire(ref: MarkTargetRef | null, anchor: Point, target: Omit<NoteWireTarget, "cardId">): { dx: number; dy: number } {
  if (ref === null) return { dx: anchor.x, dy: anchor.y };
  if (ref.kind === "card" && target.w === 0 && target.h === 0) return { dx: LEGACY_DX, dy: 0 };
  return { dx: anchor.x - (target.x + target.w), dy: anchor.y - target.y };
}
