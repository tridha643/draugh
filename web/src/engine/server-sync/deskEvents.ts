import { DESK_EVENT_TYPES } from "../../../../src/domain/eventTypes";
import type { Bounds } from "../../../../src/domain/geo";
import { isObj, type Loose } from "../loose";
import { readNumber, readString } from "./wireFields";

export interface DeskEvent {
  readonly seq: number;
  readonly type: string;
  readonly data: Loose;
}

export interface FocusTarget {
  readonly cardId: string | null;
  readonly bounds: Bounds | null;
  readonly steps?: unknown;
}

export const CARD_EVENTS: ReadonlySet<string> = new Set([
  "card.created",
  "card.updated",
  "card.written",
  "card.reverted",
]);
export const FRAME_EVENTS: ReadonlySet<string> = new Set(["card.frame", "card.placed"]);
export const MARK_EVENTS: ReadonlySet<string> = new Set([
  "mark.created",
  "mark.updated",
  "mark.acked",
  "mark.replied",
  "mark.resolved",
]);

export const STREAM_EVENT_TYPES = [
  ...DESK_EVENT_TYPES,
  "card.created",
  "card.updated",
  "card.frame",
  "mark.replied",
  "board.palette",
];

export function focusTargetOf(event: DeskEvent): FocusTarget | null {
  if (event.type === "pen.explain") return { cardId: null, bounds: null, steps: event.data.steps };
  if (event.type !== "viewport.focus") return null;
  const focus = isObj(event.data.focus) ? event.data.focus : event.data;
  const cardId = readString(focus.cardId, "") || null;
  const bounds = toBounds(focus.bounds);
  return cardId || bounds ? { cardId, bounds } : null;
}

export function parseStreamMessage(
  type: string,
  data: string,
  lastEventId: string,
): DeskEvent | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (!isObj(parsed)) return null;
    const seq = readNumber(parsed.seq, Number(lastEventId) || 0);
    const eventType = readString(parsed.type, type);
    const eventData = isObj(parsed.data) ? parsed.data : parsed;
    return { seq, type: eventType, data: eventData };
  } catch {
    return null;
  }
}

function toBounds(value: unknown): Bounds | null {
  if (!isObj(value)) return null;
  const w = readNumber(value.w, 0);
  const h = readNumber(value.h, 0);
  if (w <= 0 || h <= 0) return null;
  return { x: readNumber(value.x, 0), y: readNumber(value.y, 0), w, h };
}

export function isAgentEvent(event: DeskEvent): boolean {
  if (event.data.authorKind === "agent") return true;
  if (event.data.authorKind === "human") return false;
  return typeof event.data.instance === "string"
    ? event.data.instance !== "local@loopback"
    : true;
}
