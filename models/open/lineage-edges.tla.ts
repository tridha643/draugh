/**
 * Models two `connect_cards` calls and a human deleting cards (`src/control/canvas.ts`, `src/control/cards.ts`).
 * `connectCards` checks both cards and the tree rule against a snapshot, then `setEdge` adds the edge in a later
 * transaction (`src/adapters/kyber/store.ts`), so it is two steps. A delete drops the card and its edges in one.
 *
 * `writeCard`, `placeCard` and `forkCard` check edges the same way. Left out: disconnects, edge styles,
 * restores, and a second delete.
 * The tree check restates `validateTreeEdgeAdditions`, because TLA-ts can't load `board.ts` (it imports node:crypto).
 */
type Agent = "claude" | "codex";
type Card = "a" | "b" | "c";
interface Edge {
  from: Card;
  to: Card;
}

let cards: Card[] = ["a", "b", "c"];
let edges: Edge[] = [];
let checked: { claude: Edge | null; codex: Edge | null } = { claude: null, codex: null };
let saved = { claude: false, codex: false };

const parentsOf = (card: Card) => edges.filter((edge) => edge.to === card).map((edge) => edge.from);

/** Each agent adds one edge, so no path is longer than two. */
const hasAncestor = (start: Card, target: Card) =>
  start === target ||
  edges.some(
    (edge) =>
      edge.to === start && (edge.from === target || edges.some((up) => up.to === edge.from && up.from === target)),
  );

export const checkEdge = (agent: Agent, from: Card, to: Card) => {
  if (checked[agent] !== null || saved[agent] || from === to) return;
  if (!cards.includes(from) || !cards.includes(to)) return;
  if (parentsOf(to).length > 0 || hasAncestor(from, to)) return;
  checked = { ...checked, [agent]: { from, to } };
};

export const saveEdge = (agent: Agent) => {
  const edge = checked[agent];
  if (edge === null) return;
  if (!edges.some((other) => other.from === edge.from && other.to === edge.to)) edges = [...edges, edge];
  checked = { ...checked, [agent]: null };
  saved = { ...saved, [agent]: true };
};

export const deleteCard = (card: Card) => {
  if (cards.length < 3) return;
  cards = cards.filter((other) => other !== card);
  edges = edges.filter((edge) => edge.from !== card && edge.to !== card);
};

export const everyCardHasAtMostOneParent = () =>
  parentsOf("a").length < 2 && parentsOf("b").length < 2 && parentsOf("c").length < 2;

export const edgesNeverFormACycle = () => edges.every((edge) => !hasAncestor(edge.from, edge.to));

export const everyEdgeJoinsTwoCards = () => edges.every((edge) => cards.includes(edge.from) && cards.includes(edge.to));
