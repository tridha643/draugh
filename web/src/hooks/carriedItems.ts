import { isLineInk } from "../engine/lineBindings";
import { targetKey } from "../engine/snapTargets";
import type { Board, Card, InkShape } from "../types";

export function carriedKeys(
  cardIds: Iterable<string>,
  inkIds: Iterable<string>,
  frameIds: Iterable<string> = [],
): Set<string> {
  return new Set([
    ...[...cardIds].map((id) => targetKey("card", id)),
    ...[...inkIds].map((id) => targetKey("shape", id)),
    ...[...frameIds].map((id) => targetKey("frame", id)),
  ]);
}

export function lineIdsIn(ink: readonly InkShape[], ids: ReadonlySet<string>): Set<string> {
  return new Set(ink.filter((shape) => ids.has(shape.id) && isLineInk(shape)).map((shape) => shape.id));
}

export function withRig(
  board: Board,
  result: { readonly cards: readonly Card[]; readonly shapes: readonly InkShape[] },
): Board {
  if (result.cards === board.cards && result.shapes === board.ink) return board;
  return { ...board, cards: result.cards, ink: result.shapes };
}
