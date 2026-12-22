import type { Edge, Mark, MarkNoteData, MarkTargetRef } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { edgeGeometry } from "./edgeGeometry";
import { noteAnchor } from "./notePlacement";
import { EMPTY_BOUNDS } from "./planeGeometry";
import { markRef } from "./notes";
import { type TargetLookup, type TargetBoard, targetLookup } from "./noteTargetBounds";

function lazyIds(items: readonly { readonly id: string }[]): (id: string) => boolean {
  let ids: Set<string> | undefined;
  return (id) => {
    ids ??= new Set(items.map((item) => item.id));
    return ids.has(id);
  };
}

type TargetPresence = Record<MarkTargetRef["kind"], (id: string) => boolean>;

const always = (): boolean => true;

function targetPresence(prev: TargetBoard, next: TargetBoard): TargetPresence {
  const cardsSame = prev.cards === next.cards;
  const hasCard = lazyIds(next.cards);
  let edgeById: Map<string, Edge> | undefined;
  const hasEdge = (id: string): boolean => {
    edgeById ??= new Map(next.edges.map((e) => [e.id, e]));
    const edge = edgeById.get(id);
    return edge !== undefined && hasCard(edge.from) && hasCard(edge.to);
  };
  return {
    card: cardsSame ? always : hasCard,
    shape: prev.ink === next.ink ? always : lazyIds(next.ink),
    frame: prev.frames === next.frames ? always : lazyIds(next.frames),
    primitive: prev.primitives === next.primitives ? always : lazyIds(next.primitives ?? []),
    edge: prev.edges === next.edges && cardsSame ? always : hasEdge,
  };
}

export function detachOrphanNotes<B extends TargetBoard & { readonly marks: readonly Mark[] }>(prev: TargetBoard, next: B): B {
  if (prev === next || next.marks.length === 0) return next;
  const has = targetPresence(prev, next);

  let before: TargetLookup | undefined;
  const marks = next.marks.map((m) => {
    const ref = m.note ? markRef(m) : null;
    if (!m.note || !ref || has[ref.kind](ref.id)) return m;
    before ??= targetLookup(prev);
    const was = before(ref);
    return was ? { ...m, cardId: null, targetRef: undefined, note: { ...m.note, ...noteAnchorPoint(was, m.note) } } : m;
  });
  return marks.every((m, i) => m === next.marks[i]) ? next : { ...next, marks };
}

const noteAnchorPoint = (box: Bounds, note: Pick<MarkNoteData, "dx" | "dy">): { dx: number; dy: number } => {
  const at = noteAnchor(box, note);
  return { dx: at.x, dy: at.y };
};

export interface DragCarry {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly frames: ReadonlySet<string>;
}

const shifted = (b: Bounds, dx: number, dy: number): Bounds => ({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });

function carriedIds(kind: MarkTargetRef["kind"], carry: DragCarry): ReadonlySet<string> | null {
  switch (kind) {
    case "card":
      return carry.cards;
    case "shape":
      return carry.ink;
    case "frame":
      return carry.frames;
    default:
      return null;
  }
}

export function noteFollower(board: TargetBoard, targets: TargetLookup, ref: MarkTargetRef, carry: DragCarry): ((dx: number, dy: number) => Bounds) | null {
  if (ref.kind === "edge") return edgeFollower(board, targets, ref.id, carry.cards);
  const base = targets(ref);
  return base && carriedIds(ref.kind, carry)?.has(ref.id) ? (dx, dy) => shifted(base, dx, dy) : null;
}

function edgeFollower(board: TargetBoard, targets: TargetLookup, id: string, cards: ReadonlySet<string>): ((dx: number, dy: number) => Bounds) | null {
  const edge = board.edges.find((e) => e.id === id);
  const a = edge ? targets({ kind: "card", id: edge.from }) : null;
  const b = edge ? targets({ kind: "card", id: edge.to }) : null;
  if (!edge || !a || !b || (!cards.has(edge.from) && !cards.has(edge.to))) return null;
  const at = (box: Bounds, card: string, dx: number, dy: number): Bounds => (cards.has(card) ? shifted(box, dx, dy) : box);
  return (dx, dy) => ({ ...EMPTY_BOUNDS, ...edgeGeometry(at(a, edge.from, dx, dy), at(b, edge.to, dx, dy), edge).mid });
}

const boxKey = (b: Bounds | null): string => (b ? `${b.x},${b.y},${b.w},${b.h}` : "");

export function movedTargetNotes(prev: TargetBoard, next: TargetBoard & { readonly marks: readonly Mark[] }): string[] {
  if (!next.marks.length) return [];
  const before = targetLookup(prev);
  const after = targetLookup(next);
  return next.marks.flatMap((m) => {
    const ref = markRef(m);
    if (!ref || !m.note || m.status === "resolved") return [];
    const now = after(ref);
    return now && boxKey(now) !== boxKey(before(ref)) ? [m.id] : [];
  });
}
