import type { Caller, DeskApiHandlers, DeskEvent } from "../../domain/api.ts";
import { markDigest, type CardDigest, type MarkDigest, type ReviewMarkDigest } from "../../domain/events.ts";
import type { MarkSummaryView } from "../../domain/mark-views.ts";

const EMPTY_LOOKUPS = {
  visible: [],
  marks: new Map<string | null, ReviewMarkDigest>(),
  cards: new Map<string | null, CardDigest>(),
};

const liveMarkIds = (event: DeskEvent): ReadonlyArray<string> =>
  event.marks === undefined ? (event.markIds ?? (event.markId === null ? [] : [event.markId])) : [];

const currentMarks = async (handlers: DeskApiHandlers, wanted: Set<string>, caller: Caller) => {
  const marks: MarkSummaryView[] = [];
  let since = 0;
  while (wanted.size) {
    const page = await handlers.listMarks({ status: "all", since }, caller);
    for (const mark of page.items) {
      if (wanted.delete(mark.id)) marks.push(mark);
    }
    const last = page.items.at(-1);
    if (last === undefined) break;
    since = last.seq;
  }
  return marks;
};

export const eventLookups = async (handlers: DeskApiHandlers, batch: ReadonlyArray<DeskEvent>, caller: Caller) => {
  if (batch.length === 0) return EMPTY_LOOKUPS;
  const marks = new Map<string | null, ReviewMarkDigest>();
  const agentNotes = new Set<string | null>();
  for (const mark of await currentMarks(handlers, new Set(batch.flatMap(liveMarkIds)), caller)) {
    if (mark.authorKind === "agent") agentNotes.add(mark.id);
    else marks.set(mark.id, { id: mark.id, cardId: mark.target.cardId, ...markDigest(mark) });
  }
  // why: legacy edits and resolves may have only a human actor recorded for an agent note.
  const visible = batch.filter((event) => !event.type.startsWith("mark.") || !agentNotes.has(event.markId));
  const cards = visible.some((event) => event.cardId !== null) ? (await handlers.snapshot({}, caller)).cards : [];
  return {
    visible,
    marks,
    cards: new Map<string | null, CardDigest>(cards.map((card) => [card.id, { title: card.title, kind: card.kind }])),
  };
};

export const optionalDetail = <V>(key: "mark" | "marks" | "card", value: V | undefined): Record<string, V> =>
  value === undefined ? {} : { [key]: value };

export const plainDigest = ({ id: _id, cardId: _cardId, ...digest }: ReviewMarkDigest): MarkDigest => digest;

export const reviewMarksOf = (
  event: DeskEvent,
  byId: ReadonlyMap<string | null, ReviewMarkDigest>,
): ReadonlyArray<ReviewMarkDigest> | undefined => {
  if (event.markIds === undefined) return undefined;
  const found = event.markIds.flatMap((id) => {
    const item = byId.get(id);
    return item === undefined ? [] : [item];
  });
  return found.length === 0 ? undefined : found;
};
