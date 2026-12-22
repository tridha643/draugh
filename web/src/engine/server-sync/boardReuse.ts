import { sameCard, sameFrame, sameImage, sameXPost } from "./cardEquality";
import type { Board, Card } from "../../types";

export function reuseBoard(previous: Board, next: Board): Board {
  const unchanged =
    next.cards === previous.cards &&
    next.frames === previous.frames &&
    next.edges === previous.edges &&
    next.marks === previous.marks &&
    next.ink === previous.ink &&
    next.primitives === previous.primitives &&
    next.seq === previous.seq;
  return unchanged ? previous : next;
}

export function guardDrag(next: Card, previous: Card | undefined, dragging: ReadonlySet<string>): Card {
  if (!previous || !dragging.has(next.id)) return next;
  return { ...next, frame: { ...next.frame, x: previous.frame.x, y: previous.frame.y } };
}

export function reuseById<T extends { readonly id: string }>(
  previous: readonly T[],
  next: readonly T[],
  isSame: (left: T, right: T) => boolean,
): readonly T[] {
  if (previous === next) return previous;
  if (previous.length === 0 && next.length > 0) return next;
  const byId = new Map(previous.map((item) => [item.id, item]));
  const output = next.map((item) => {
    const existing = byId.get(item.id);
    return existing !== undefined && isSame(existing, item) ? existing : item;
  });
  return output.length === previous.length && output.every((item, i) => item === previous[i]) ? previous : output;
}

export function reuseCard(previous: Card | undefined, next: Card): Card {
  if (!previous) return next;
  if (sameCard(previous, next)) return previous;
  const frame = sameFrame(previous.frame, next.frame) ? previous.frame : next.frame;
  const x = sameXPost(previous.x, next.x) ? previous.x : next.x;
  const image = sameImage(previous.image, next.image) ? previous.image : next.image;
  if (frame === next.frame && x === next.x && image === next.image) return next;
  return { ...next, frame, x, image };
}
