import { WEBHOOK_EVENTS, type WebhookEvent } from "./api.ts";
import { MARK_TARGET_KINDS } from "./board-values.ts";
import { eventNameOf } from "./events.ts";

const DESCRIPTIONS = {
  "review.submitted":
    "A human clicked Send to agent to submit a review batch (or confirmed an interactive card prompt). Recommended default trigger.",
  "mark.created": "A human drew a red-pen mark or left a sticky note on the board (raw draft event).",
  "mark.updated": "A human edited a mark's note, tone, anchor, or target (raw draft event).",
  "mark.resolved": "A human resolved a mark.",
  "card.written": "A card was created, revised, ingested, or reverted.",
  "board.updated": "A card was placed or deleted, or the canvas, edges, palette, or board history changed.",
} satisfies Record<WebhookEvent, string>;

const FILTER_SCHEMA = {
  type: "object",
  properties: {
    boardId: { type: "string", description: "Board to watch; omit for the session board (normally main)." },
    cardId: { type: "string", description: "Only events about this card." },
  },
  additionalProperties: false,
} as const;

const NULLABLE_STRING = { type: ["string", "null"] } as const;

const REF_SCHEMA = {
  type: "object",
  required: ["kind", "id"],
  properties: { kind: { enum: MARK_TARGET_KINDS }, id: { type: "string" } },
} as const;

const VIEW_SCHEMA = {
  type: "object",
  description: "The card version, visible props and, for an instance, its main component.",
  properties: {
    rev: { type: "integer" },
    props: { type: "object" },
    component: { type: "object", properties: { id: { type: "string" }, rev: { type: "integer" } } },
  },
} as const;

const CARD_REV_SCHEMA = { type: "integer", description: "The card's version when the mark was drawn." } as const;

const PAYLOAD_SCHEMA = {
  type: "object",
  required: ["boardId", "seq", "type", "instance", "authorKind", "cardId", "markId", "summary"],
  properties: {
    boardId: { type: "string" },
    seq: { type: "integer" },
    type: { type: "string", description: "The underlying Draugh event type, e.g. card.placed." },
    instance: { type: "string", description: "name@label of the author." },
    authorKind: { type: ["string", "null"], enum: ["human", "agent", null] },
    cardId: NULLABLE_STRING,
    markId: NULLABLE_STRING,
    markIds: { type: "array", items: { type: "string" } },
    message: { type: "string" },
    summary: { type: "string" },
    mark: {
      type: "object",
      description: "Submitted mark for a review, otherwise the current mark.",
      properties: {
        text: { type: "string" },
        status: { type: "string" },
        author: { type: "string" },
        selector: NULLABLE_STRING,
        snippet: NULLABLE_STRING,
        ref: REF_SCHEMA,
        view: VIEW_SCHEMA,
        cardRev: CARD_REV_SCHEMA,
      },
    },
    markSource: { const: "current", description: "Legacy review enriched from current marks." },
    marks: {
      type: "array",
      description: "For review.submitted, every submitted mark's id, cardId, text, status, and target.",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          cardId: NULLABLE_STRING,
          text: { type: "string" },
          status: { type: "string" },
          author: { type: "string" },
          selector: NULLABLE_STRING,
          snippet: NULLABLE_STRING,
          ref: REF_SCHEMA,
          view: VIEW_SCHEMA,
          cardRev: CARD_REV_SCHEMA,
        },
      },
    },
    card: {
      type: "object",
      description: "Poll only: the card's current title and kind.",
      properties: { title: { type: "string" }, kind: { type: "string" } },
    },
  },
} as const;

export const EVENT_CATALOG = WEBHOOK_EVENTS.map((event) => ({
  name: eventNameOf(event),
  description: DESCRIPTIONS[event],
  delivery: ["poll", "webhook"],
  inputSchema: FILTER_SCHEMA,
  payloadSchema: PAYLOAD_SCHEMA,
}));
