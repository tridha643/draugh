import { sameInkShape } from "./inkEquality";
import { sameMark } from "./markEquality";
import { isObj, type Loose } from "../loose";
import { readString } from "./wireFields";
import { CARD_EVENTS, FRAME_EVENTS, MARK_EVENTS, type DeskEvent } from "./deskEvents";
import { markShapes } from "./inkDecode";
import { toCard } from "./cardDecode";
import { toMark } from "./markDecode";
import type { Board, Mark } from "../../types";
import { guardDrag, reuseById, reuseCard } from "./boardReuse";

export function applyEvent(
  board: Board,
  event: DeskEvent,
  dragging: ReadonlySet<string>,
): Board | null {
  if (event.seq > 0 && event.seq <= board.seq) return board;
  const next = applyKnownEvent(board, event, dragging);
  if (next === null) return null;
  const seq = Math.max(board.seq, event.seq);
  return next === board && seq === board.seq ? board : { ...next, seq };
}

export function removeCards(board: Board, ids: ReadonlySet<string>): Board {
  if (!board.cards.some((card) => ids.has(card.id))) return board;
  return {
    ...board,
    cards: board.cards.filter((card) => !ids.has(card.id)),
    edges: board.edges.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to)),
  };
}

function applyKnownEvent(
  board: Board,
  event: DeskEvent,
  dragging: ReadonlySet<string>,
): Board | null {
  const payload = event.data.card ?? event.data.mark ?? event.data;
  if (CARD_EVENTS.has(event.type)) return upsertCard(board, payload, dragging);
  if (FRAME_EVENTS.has(event.type)) return patchFrame(board, event.data, dragging);
  if (MARK_EVENTS.has(event.type)) return upsertMark(board, payload);
  if (event.type === "card.deleted") {
    return removeCards(board, new Set([readString(event.data.cardId ?? event.data.id, "")]));
  }
  return null;
}

function upsertCard(board: Board, rawCard: unknown, dragging: ReadonlySet<string>): Board | null {
  const cardId = isObj(rawCard) ? rawCard.id : undefined;
  const previous = board.cards.find((card) => card.id === cardId);
  const parsed = toCard(rawCard, previous);
  if (!parsed) return null;
  const card = reuseCard(previous, guardDrag(parsed, previous, dragging));
  if (previous) {
    if (card === previous) return board;
    return { ...board, cards: board.cards.map((entry) => (entry.id === card.id ? card : entry)) };
  }
  const topOrder = board.cards.reduce((max, entry) => Math.max(max, entry.order), -1);
  return { ...board, cards: [...board.cards, { ...card, order: topOrder + 1 }] };
}

function patchFrame(board: Board, data: Loose, dragging: ReadonlySet<string>): Board | null {
  const cardId = readString(data.cardId ?? data.id, "");
  const previous = board.cards.find((card) => card.id === cardId);
  const source = isObj(data.frame) ? data.frame : data;
  const hasGeometry =
    typeof source.x === "number" ||
    typeof source.y === "number" ||
    typeof source.w === "number" ||
    typeof source.h === "number";
  if (!previous || !hasGeometry) return null;
  return upsertCard(board, { id: cardId, frame: { ...previous.frame, ...source } }, dragging);
}

function upsertMark(board: Board, rawMark: unknown): Board | null {
  const mark = toMark(rawMark);
  if (!mark) return null;
  const previous = board.marks.find((entry) => entry.id === mark.id);
  const merged = previous ? { ...previous, ...mark, note: mark.note ?? previous.note } : mark;
  const nextMark = previous && sameMark(previous, merged) ? previous : merged;
  const marks = replaceOrAppendMark(board.marks, previous, nextMark);
  const shapes = markShapes(rawMark);
  const ink = shapes.length
    ? reuseById(
        board.ink,
        [...board.ink.filter((shape) => shape.markId !== mark.id), ...shapes],
        sameInkShape,
      )
    : board.ink;
  if (marks === board.marks && ink === board.ink) return board;
  return { ...board, marks, ink };
}

function replaceOrAppendMark(
  marks: readonly Mark[],
  previous: Mark | undefined,
  nextMark: Mark,
): readonly Mark[] {
  if (!previous) return [...marks, nextMark];
  if (nextMark === previous) return marks;
  return marks.map((entry) => (entry.id === nextMark.id ? nextMark : entry));
}
