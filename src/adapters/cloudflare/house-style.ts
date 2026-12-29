import type { Caller } from "../../domain/api.ts";
import { DEFAULT_BOARD_SLUG } from "../../domain/identifiers.ts";
import { GUIDE_REQUIRED, HOUSE_STYLE_CARD_ID, HOUSE_STYLE_POINTER, makeGuideReads } from "../../domain/house-style.ts";

type GetCard = (boardId: string, cardId: string) => { readonly content: string; readonly baseVersion: string } | null;

export const WORKER_HOUSE_STYLE = `## House style\n\n${HOUSE_STYLE_POINTER}`;

export const makeWorkerGuide = (getCard: GetCard) => {
  const reads = makeGuideReads();
  const saved = () => getCard(DEFAULT_BOARD_SLUG, HOUSE_STYLE_CARD_ID);
  return {
    read: (guide: string, caller: Caller) => reads.read(guide, caller, saved()),
    problem: (caller: Caller) => (caller.kind === "agent" && reads.required(caller, saved()) ? GUIDE_REQUIRED : null),
  };
};
