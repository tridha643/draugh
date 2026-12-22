import { sameFrame } from "./server-sync/cardEquality";
import type { Board, Card } from "../types";
import type { Point } from "../../../src/domain/geo";
import { containsPoint } from "./planeGeometry";

export function cardAt(cards: readonly Card[], point: Point): Card | null {
  let topCard: Card | null = null;
  for (const card of cards) {
    if (containsPoint(card.frame, point) && (topCard === null || card.order > topCard.order)) {
      topCard = card;
    }
  }
  return topCard;
}

export function moveCards(board: Board, ids: ReadonlySet<string>, dx: number, dy: number): Board {
  if (dx === 0 && dy === 0) return board;
  const cards = board.cards.map((card) => {
    if (!ids.has(card.id)) return card;
    return { ...card, frame: { ...card.frame, x: card.frame.x + dx, y: card.frame.y + dy } };
  });
  return { ...board, cards };
}

export function bringToFront(board: Board, ids: ReadonlySet<string>): Board {
  const chosen = board.cards.filter((card) => ids.has(card.id)).sort(compareByOrder);
  const highestUnselected = board.cards.reduce<number | null>((maxOrder, card) => {
    if (ids.has(card.id)) return maxOrder;
    return maxOrder === null || card.order > maxOrder ? card.order : maxOrder;
  }, null);
  if (
    chosen.length === 0 ||
    highestUnselected === null ||
    chosen.every((card) => card.order > highestUnselected)
  ) {
    return board;
  }
  const raisedOrders = new Map(chosen.map((card, index) => [card.id, highestUnselected + 1 + index]));
  return {
    ...board,
    cards: board.cards.map((card) => {
      const nextOrder = raisedOrders.get(card.id);
      return nextOrder === undefined ? card : { ...card, order: nextOrder };
    }),
  };
}

export function stackRanks(cards: readonly Card[]): Map<string, number> {
  const sorted = [...cards].sort(compareByOrder);
  return new Map(sorted.map((card, index) => [card.id, index + 1]));
}

export function changedFrames(
  previous: Board,
  next: Board,
): Array<{ readonly card: Card; readonly zIndex: number; readonly geomChanged: boolean }> {
  if (previous.cards === next.cards) return [];
  const previousById = new Map(previous.cards.map((card) => [card.id, card]));
  const previousRanks = stackRanks(previous.cards);
  const nextRanks = stackRanks(next.cards);

  return next.cards.flatMap((card) => {
    const oldCard = previousById.get(card.id);
    if (!oldCard) return [];
    const rank = nextRanks.get(card.id) ?? 1;
    const geomChanged = !sameFrame(oldCard.frame, card.frame);
    const rankChanged = oldCard.order !== card.order || previousRanks.get(card.id) !== rank;
    return geomChanged || rankChanged ? [{ card, zIndex: rank - 1, geomChanged }] : [];
  });
}

function compareByOrder(left: Card, right: Card): number {
  return left.order - right.order;
}
