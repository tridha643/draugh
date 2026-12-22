// why: the store checks both cards and the tree rule in the transaction that adds the edge, so a connect is one step. TLA-ts can't load `board.ts` (it imports node:crypto), so the tree check is restated. Not checked: disconnects, edge styles, restores, a second delete and `write_card` edges from a card that isn't on the Board yet.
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

// why: each agent adds one edge, so no path is longer than two.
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
