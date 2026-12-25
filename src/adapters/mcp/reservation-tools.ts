import { Schema } from "effect";
import type { Caller, DeskApiHandlers } from "../../domain/api.ts";
import type { CardId } from "../../domain/board-ids.ts";
import { ReserveRequest } from "../../domain/reservations.ts";
import { defineBoardTool, LOCAL_CREATE } from "./tool-definition.ts";
import { jsonResult } from "./tool-output.ts";
import { OptionalBoardId } from "./tool-schemas.ts";

export const cardReservation = async (id: CardId, handlers: DeskApiHandlers, caller: Caller) => {
  const { reservations } = await handlers.reservations(caller);
  const reservation = reservations.find(({ target }) => target.kind === "card" && target.id === id);
  return reservation && { reservation };
};

export const reserveCardTool = defineBoardTool({
  name: "reserve_card",
  title: "Reserve card",
  description:
    "Tell other agents that you are editing a card or frame. If a claim returns held: false, reservation names the agent that has it. Work elsewhere and claim again later. If its wantedBy names you, you get it when they release it. A release always returns held: false. Reservations end by themselves and never block a write, so still pass baseVersion.",
  hints: LOCAL_CREATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    action: ReserveRequest.fields.action.annotate({
      description:
        "claim before editing. renew to keep it longer. release when done, which passes it to the agent in wantedBy, or to leave the queue.",
    }),
    target: ReserveRequest.fields.target.annotate({
      description: "The card or canvas frame. A frame does not cover the cards inside it.",
    }),
    minutes: ReserveRequest.fields.minutes.annotate({ description: "How long to hold it from now. Default 10." }),
    note: ReserveRequest.fields.note.annotate({ description: "What you are changing, shown on the board." }),
  }),
  recover: {
    conflict: "It ended, or a person cleared it. Stop, call read_card, and claim it again only if you still need it.",
    not_found: "Call board_snapshot for valid card and frame ids.",
    forbidden: "Claim it to wait for it, or ask the human.",
  },
  run: async (a, h, caller) => jsonResult(await h.reserve(a, caller)),
});
