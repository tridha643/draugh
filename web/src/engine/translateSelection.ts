import type { RigItem, RigShape } from "./rigShapes";

export const NUDGE_STEP = 1;
export const NUDGE_STEP_SHIFT = 10;

export interface RigResult<C extends RigItem, S extends RigShape> {
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
}

export function translateShape<S extends RigShape>(shape: S, dx: number, dy: number): S {
  if (dx === 0 && dy === 0) return shape;
  switch (shape.kind) {
    case "stroke":
      return {
        ...shape,
        points: shape.points.map(([x, y, pressure]) => [x + dx, y + dy, pressure] as const),
      };
    case "text":
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    default:
      return {
        ...shape,
        x1: shape.x1 + dx,
        y1: shape.y1 + dy,
        x2: shape.x2 + dx,
        y2: shape.y2 + dy,
        ...(shape.curve ? { curve: { x: shape.curve.x + dx, y: shape.curve.y + dy } } : {}),
        ...(shape.waypoints ? { waypoints: shape.waypoints.map(({ x, y }) => ({ x: x + dx, y: y + dy })) } : {}),
      };
  }
}

export function nudgeSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  dx: number,
  dy: number,
): RigResult<C, S> {
  if (dx === 0 && dy === 0) return { cards, shapes };
  const nextCards =
    selectedCardIds.size === 0
      ? cards
      : cards.map((card) => (selectedCardIds.has(card.id) ? translateCard(card, dx, dy) : card));
  const nextShapes =
    selectedInkIds.size === 0
      ? shapes
      : shapes.map((shape) => (selectedInkIds.has(shape.id) ? translateShape(shape, dx, dy) : shape));
  return { cards: nextCards, shapes: nextShapes };
}

export function duplicateInkShapes<S extends RigShape>(
  shapes: readonly S[],
  selectedInkIds: ReadonlySet<string>,
  offset = 16,
  createId: () => string = freshInkId,
  createSeed: () => number = freshSeed,
): { readonly shapes: readonly S[]; readonly newIds: string[] } {
  const copies: S[] = [];
  const newIds: string[] = [];
  for (const shape of shapes) {
    if (!selectedInkIds.has(shape.id)) continue;
    const id = createId();
    newIds.push(id);
    copies.push({ ...translateShape(shape, offset, offset), id, seed: createSeed() });
  }
  return copies.length === 0 ? { shapes, newIds } : { shapes: [...shapes, ...copies], newIds };
}

export function translateCard<C extends RigItem>(card: C, dx: number, dy: number): C {
  if (dx === 0 && dy === 0) return card;
  return { ...card, frame: { ...card.frame, x: card.frame.x + dx, y: card.frame.y + dy } };
}

function freshInkId(): string {
  return `ink-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function freshSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}
