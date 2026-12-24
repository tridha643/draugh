import { DEFAULT_BOARD_SLUG } from "../../domain/identifiers.ts";
import { HOUSE_STYLE_CARD_ID, HOUSE_STYLE_POINTER, withHouseStyle } from "../../domain/house-style.ts";

type GetCard = (boardId: string, cardId: string) => { readonly content: string } | null;

export const WORKER_HOUSE_STYLE = `## House style\n\n${HOUSE_STYLE_POINTER}`;

export const workerDesignGuide = (guide: string, getCard: GetCard): string =>
  withHouseStyle(guide, getCard(DEFAULT_BOARD_SLUG, HOUSE_STYLE_CARD_ID)?.content ?? null);
