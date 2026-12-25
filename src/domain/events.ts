import { WEBHOOK_EVENTS, type DeskEvent, type WebhookEvent } from "./api.ts";
import type { MarkRecord, MarkTargetRef, PickedView } from "./mark-record.ts";

const WEBHOOK_EVENT_BY_TYPE: ReadonlyMap<DeskEvent["type"], WebhookEvent> = new Map([
  ["review.submitted", "review.submitted"],
  ["mark.created", "mark.created"],
  ["mark.updated", "mark.updated"],
  ["mark.resolved", "mark.resolved"],
  ["card.written", "card.written"],
  ["card.reverted", "card.written"],
  ["card.placed", "board.updated"],
  ["card.deleted", "board.updated"],
  ["palette.changed", "board.updated"],
  ["canvas.updated", "board.updated"],
  ["board.restored", "board.updated"],
]);

export const matchesEventCard = (event: DeskEvent, cardId: string | null | undefined): boolean =>
  cardId == null || event.cardId === cardId || event.marks?.some((mark) => mark.cardId === cardId) === true;

export const webhookEventOf = (type: DeskEvent["type"]): WebhookEvent | null => WEBHOOK_EVENT_BY_TYPE.get(type) ?? null;

export const publicEventOf = (
  event: Pick<DeskEvent, "type" | "authorKind" | "markAuthorKind">,
): WebhookEvent | null => {
  const markAuthor = event.markAuthorKind ?? event.authorKind;
  return markAuthor === "agent" && event.type.startsWith("mark.") ? null : webhookEventOf(event.type);
};

export const eventNameOf = (event: WebhookEvent): string => `draugh.${event}`;

const EVENT_BY_NAME: ReadonlyMap<string, WebhookEvent> = new Map(
  WEBHOOK_EVENTS.map((event) => [eventNameOf(event), event]),
);

export const webhookEventNamed = (name: string): WebhookEvent | null => EVENT_BY_NAME.get(name) ?? null;

const reviewSummary = (event: DeskEvent, boardId: string): string => {
  const ids = event.markIds ?? [];
  const noun = ids.length === 1 ? "1 mark" : `${ids.length} marks`;
  const what = ids.length === 0 ? "review" : `${noun} (${ids.join(", ")})`;
  const card = event.cardId === null ? "" : ` on card ${event.cardId}`;
  return `${event.instance} submitted ${what}${card} (board ${boardId})`;
};

export const eventSummary = (event: DeskEvent, boardId: string): string => {
  if (event.type === "review.submitted") return reviewSummary(event, boardId);
  const mark = event.markId === null ? "" : ` mark ${event.markId}`;
  const card = event.cardId === null ? "" : ` on card ${event.cardId}`;
  return `${event.instance} ${event.type}${mark}${card} (board ${boardId})`;
};

export interface MarkDigest {
  readonly text: string;
  readonly status: string;
  readonly author: string;
  readonly selector: string | null;
  readonly snippet: string | null;
  readonly ref?: MarkTargetRef;
  readonly view?: typeof PickedView.Type;
  readonly cardRev?: number;
}

export interface ReviewMarkDigest extends MarkDigest {
  readonly id: string;
  readonly cardId: string | null;
}

interface MarkFields {
  readonly text: string;
  readonly status: string;
  readonly author: string;
  readonly cardRev?: number;
  readonly view?: typeof PickedView.Type;
  readonly target: {
    readonly ref?: MarkTargetRef;
    readonly element?: {
      readonly selector: string;
      readonly textSnippet: string;
      readonly view?: typeof PickedView.Type;
    };
  };
}

export const markDigest = (mark: MarkFields): MarkDigest => {
  const view = mark.target.element?.view ?? mark.view;
  return {
    text: mark.text,
    status: mark.status,
    author: mark.author,
    selector: mark.target.element?.selector ?? null,
    snippet: mark.target.element?.textSnippet ?? null,
    ...(mark.target.ref ? { ref: mark.target.ref } : {}),
    ...(view === undefined ? {} : { view }),
    ...(mark.cardRev === undefined ? {} : { cardRev: mark.cardRev }),
  };
};

export const reviewMarks = (marks: ReadonlyArray<MarkRecord>) => {
  const cards = new Set(marks.map((mark) => mark.target.cardId));
  return {
    cardId: cards.size === 1 ? (marks[0]?.target.cardId ?? null) : null,
    marks: marks.map((mark) => ({ ...markDigest(mark), id: mark.id, cardId: mark.target.cardId, author: mark.author })),
  };
};

export interface CardDigest {
  readonly title: string;
  readonly kind: string;
}

interface EventData {
  readonly boardId: string;
  readonly seq: number;
  readonly type: DeskEvent["type"];
  readonly instance: string;
  readonly authorKind: "human" | "agent" | null;
  readonly cardId: string | null;
  readonly markId: string | null;
  readonly markIds?: ReadonlyArray<string>;
  readonly message?: string;
  readonly summary: string;
  readonly mark?: MarkDigest;
  readonly marks?: ReadonlyArray<ReviewMarkDigest>;
  readonly card?: CardDigest;
}

export const eventData = (event: DeskEvent, boardId: string): EventData => ({
  boardId,
  seq: event.seq,
  type: event.type,
  instance: event.instance,
  authorKind: event.authorKind ?? null,
  cardId: event.cardId,
  markId: event.markId,
  ...(event.markIds === undefined ? {} : { markIds: event.markIds }),
  ...(event.message === undefined ? {} : { message: event.message }),
  ...(event.marks === undefined ? {} : { marks: event.marks }),
  summary: eventSummary(event, boardId),
});

export const occurrenceOf = (event: DeskEvent, name: WebhookEvent, data: EventData) => ({
  eventId: `${data.boardId}:${event.seq}`,
  name: eventNameOf(name),
  timestamp: event.at,
  data,
});

export const routinePayloadOf = (event: DeskEvent, name: WebhookEvent, boardId: string) => ({
  event: name,
  boardId,
  cardId: event.cardId,
  markId: event.markId,
  ...(event.markIds === undefined ? {} : { markIds: event.markIds }),
  summary: eventSummary(event, boardId),
  payload: event,
});
