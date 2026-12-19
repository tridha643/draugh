/**
 * Models two agents creating cards without a frame (`autoPlacement` in `src/control/cards.ts`). Each agent may put its
 * card beside the board's first card or in the top row. `autoCardOrigin` is the real function.
 *
 * The store (`src/adapters/kyber/store.ts`) picks the spot in the transaction that saves the card, so a create is one
 * step. Picking it from a snapshot in an earlier step instead stacks both cards on one spot.
 *
 * Left out: drawings and frames, and X ingest, which picks its spot in the same transaction with its own rule.
 */
import { autoCardOrigin } from "../src/domain/placement.ts";

type Agent = "claude" | "codex";
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SIZE = { w: 640, h: 480 };
const FIRST: Box = { x: 0, y: 0, w: 640, h: 480 };

let cards: Box[] = [FIRST];
let created = { claude: false, codex: false };

export const createCard = (agent: Agent, isChild: boolean) => {
  if (created[agent]) return;
  cards = [...cards, { ...SIZE, ...autoCardOrigin(cards, isChild ? FIRST : null, SIZE) }];
  created = { ...created, [agent]: true };
};

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const placedCardsNeverOverlap = () =>
  cards.every((card, i) => cards.every((other, j) => i === j || !overlaps(card, other)));
