import type { Palette } from "../../../../src/domain/board-values";
import { isObj, isPalette } from "../loose";
import { readNumber, toArray } from "./wireFields";
import type { AgentPrimitive, Board, Card, Mark } from "../../types";
import { toCard } from "./cardDecode";
import { toMark } from "./markDecode";
import { toPrimitive, markShapes, toInkShape, toCanvasFrame } from "./inkDecode";
import { decodeEdges } from "./edgeDecode";

export function normalizeBoard(json: unknown): { board: Board; palette: Palette | null } {
  const payload = isObj(json) ? json : {};
  const cards = rankByZIndex(toArray(payload.cards));
  const edges = decodeEdges(toArray(payload.links ?? payload.edges));
  const rawMarks = toArray(payload.marks);
  const marks = rawMarks.map(toMark).filter((mark): mark is Mark => mark !== null);
  const standaloneInk = toArray(payload.ink).flatMap((rawShape) => {
    const decoded = toInkShape(rawShape);
    return decoded ? [decoded] : [];
  });
  const ink = uniqueById([...standaloneInk, ...rawMarks.flatMap(markShapes)]);
  const frames = uniqueById(
    toArray(payload.frames).flatMap((rawFrame) => {
      const decoded = toCanvasFrame(rawFrame);
      return decoded ? [decoded] : [];
    }),
  );
  const primitives = toArray(payload.primitives)
    .map(toPrimitive)
    .filter((primitive): primitive is AgentPrimitive => primitive !== null);
  const board: Board = {
    cards,
    frames,
    edges,
    marks,
    ink,
    primitives,
    seq: readNumber(payload.seq, 0),
  };
  return { board, palette: isPalette(payload.palette) ? payload.palette : null };
}

function uniqueById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function rankByZIndex(rawCards: readonly unknown[]): Card[] {
  const ranked = rawCards.flatMap((rawCard) => {
    const card = toCard(rawCard);
    if (!card || !isObj(rawCard)) return [];
    const frame = isObj(rawCard.frame) ? rawCard.frame : rawCard;
    return [{ card, zIndex: readNumber(frame.zIndex, 0) }];
  });
  return ranked
    .toSorted((left, right) => left.zIndex - right.zIndex)
    .map(({ card }, order) => ({ ...card, order }));
}
