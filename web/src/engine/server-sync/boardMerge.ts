import { sameCanvasFrame, sameInkShape, samePrimitive } from "./inkEquality";
import { sameEdge } from "./cardEquality";
import { sameMark } from "./markEquality";
import type { Board, Card, Mark } from "../../types";
import { reuseBoard, guardDrag, reuseById, reuseCard } from "./boardReuse";

export function mergeServerBoard(
  local: Board,
  server: Board,
  dragging: ReadonlySet<string>,
  canvas: "local" | "server" = "local",
  pendingNoteIds?: ReadonlySet<string>,
): Board {
  return reuseBoard(local, {
    cards: mergeServerCards(local.cards, server.cards, dragging),
    frames: canvas === "server" ? reuseById(local.frames, server.frames, sameCanvasFrame) : local.frames,
    edges: reuseById(local.edges, server.edges, sameEdge),
    marks: mergeMarks(local.marks, server.marks, pendingNoteIds),
    ink: canvas === "server" ? reuseById(local.ink, server.ink, sameInkShape) : local.ink,
    primitives: reuseById(local.primitives ?? [], server.primitives ?? [], samePrimitive),
    seq: Math.max(local.seq, server.seq),
  });
}

export function mergeServerCards(
  localCards: readonly Card[],
  serverCards: readonly Card[],
  dragging: ReadonlySet<string>,
): readonly Card[] {
  const remaining = new Map<string, Card>();
  for (const card of serverCards) remaining.set(card.id, card);
  const nextCards: Card[] = [];
  for (const previous of localCards) {
    const card = remaining.get(previous.id);
    remaining.delete(previous.id);
    if (card) nextCards.push(mergeServerCard(previous, card, dragging));
    else if (isStillFetching(previous)) nextCards.push(previous);
  }
  for (const card of remaining.values()) nextCards.push(card);
  return nextCards.length === localCards.length && nextCards.every((card, i) => card === localCards[i])
    ? localCards
    : nextCards;
}

const isStillFetching = (card: Card): boolean => card.id.startsWith("x-pending-") && card.x?.pending === true;

function mergeServerCard(previous: Card, card: Card, dragging: ReadonlySet<string>): Card {
  const hydrated = card.image || !previous.image ? card : { ...card, image: previous.image };
  return reuseCard(previous, guardDrag(hydrated, previous, dragging));
}

export function mergeMarks(
  localMarks: readonly Mark[],
  serverMarks: readonly Mark[],
  pendingNoteIds?: ReadonlySet<string>,
): readonly Mark[] {
  const localById = new Map(localMarks.map((mark) => [mark.id, mark]));
  const merged = serverMarks.map((serverMark) => {
    const previous = localById.get(serverMark.id);
    if (!previous) return serverMark;
    const withKey = previous.clientKey ? { ...serverMark, clientKey: previous.clientKey } : serverMark;
    const next =
      pendingNoteIds?.has(serverMark.id) && previous.note
        ? { ...withKey, note: previous.note, targetRef: previous.targetRef, cardId: previous.cardId }
        : withKey;
    return sameMark(previous, next) ? previous : next;
  });
  const localOnly = localMarks.filter((mark) => mark.id.startsWith("local-"));
  const combined = localOnly.length === 0 ? merged : [...merged, ...localOnly];
  if (
    combined.length === localMarks.length &&
    combined.every((mark, index) => mark === localMarks[index])
  ) {
    return localMarks;
  }
  return combined;
}
