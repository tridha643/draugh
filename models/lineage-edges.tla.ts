/**
 * Models two `connect_cards` calls and a human deleting cards (`src/control/canvas.ts`, `src/control/cards.ts`).
 *
 * The store (`src/adapters/kyber/store.ts`) checks both cards and the tree rule in the transaction that adds the edge,
 * so a connect is one step. Checking a snapshot in an earlier step instead allows cycles, second parents and edges to
 * deleted cards. A delete drops the card and its edges in one step.
 *
 * `writeCard`, `placeCard` and `forkCard` apply the same tree rule. Left out: disconnects, edge styles, restores, a
 * second delete, and `write_card` edges from a card that isn't on the board yet, which are accepted.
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
let connected = { claude: false, codex: false };

const parentsOf = (card: Card) => edges.filter((edge) => edge.to === card).map((edge) => edge.from);

/** Each agent adds one edge, so no path is longer than two. */
const hasAncestor = (start: Card, target: Card) =>
  start === target ||
  edges.some(
    (edge) =>
      edge.to === start && (edge.from === target || edges.some((up) => up.to === edge.from && up.from === target)),
  );

export const connectCards = (agent: Agent, from: Card, to: Card) => {
  if (connected[agent] || from === to) return;
  if (!cards.includes(from) || !cards.includes(to)) return;
  if (parentsOf(to).length > 0 || hasAncestor(from, to)) return;
  edges = [...edges, { from, to }];
  connected = { ...connected, [agent]: true };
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
