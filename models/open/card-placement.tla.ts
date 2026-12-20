/**
 * Models two agents creating cards without a frame (`autoFrame` in `src/control/cards.ts`). The spot is picked from a
 * snapshot and the card lands in a later transaction, which takes the spot as given, so a create is two steps. Each
 * agent may put its card beside the board's first card or in the top row. `autoCardOrigin` is the real function.
 *
 * Left out: drawings and frames, and X ingest, which picks its spot before a screenshot that can take seconds.
 */
import { autoCardOrigin } from "../../src/domain/placement.ts";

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
let spots: { claude: Box | null; codex: Box | null } = { claude: null, codex: null };
let created = { claude: false, codex: false };

export const pickSpot = (agent: Agent, isChild: boolean) => {
  if (spots[agent] !== null || created[agent]) return;
  spots = { ...spots, [agent]: { ...SIZE, ...autoCardOrigin(cards, isChild ? FIRST : null, SIZE) } };
};

export const createCard = (agent: Agent) => {
  const spot = spots[agent];
  if (spot === null) return;
  cards = [...cards, spot];
  spots = { ...spots, [agent]: null };
  created = { ...created, [agent]: true };
};

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const placedCardsNeverOverlap = () =>
  cards.every((card, i) => cards.every((other, j) => i === j || !overlaps(card, other)));
