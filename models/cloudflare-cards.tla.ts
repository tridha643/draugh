// why: `commitBoard` runs in `transactionSync`, so a save is one step, but the client read the Card in an earlier request. Not checked: frames, edges, kits, marks and `baseVersion` in the body.
type Client = "browser" | "agent";
interface Card {
  rev: number;
  content: number;
}

let card: Card | null = null;
let saves = 0;
let history: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
let snapshot: Card | null = null;
let seen: Record<Client, number | null> = { browser: null, agent: null };
let forkedFrom = 0;
let forkRetry: number | null = null;
let lastSaver: Client = "agent";

export const readCard = (client: Client) => {
  seen[client] = card === null ? 0 : card.content;
};

export const saveCard = (client: Client) => {
  const expected = seen[client];
  if (expected === null || saves === 3) return;
  if (expected !== (card === null ? 0 : card.content)) return;
  saves += 1;
  lastSaver = client;
  const rev = history[1] === 0 ? 1 : history[2] === 0 ? 2 : 3;
  history[rev] = saves;
  card = { rev, content: saves };
  if (snapshot === null) snapshot = { ...card };
  seen[client] = saves;
};

export const restoreFirstSnapshot = () => {
  if (snapshot === null) return;
  card = { ...snapshot };
};

export const deleteCard = () => {
  card = null;
};

export const forkCard = () => {
  if (card === null || forkedFrom !== 0) return;
  forkedFrom = card.content;
};

export const retryFork = () => {
  if (card === null || forkedFrom === 0 || forkRetry !== null) return;
  forkRetry = forkedFrom;
};

/** @always */
export const staleSavesAreRejected = (before: {
  saves: number;
  card: Card | null;
  seen: Record<Client, number | null>;
}) => saves === before.saves || before.seen[lastSaver] === (before.card === null ? 0 : before.card.content);

/** @always */
export const savedRevisionsNeverChange = (before: { history: Record<1 | 2 | 3, number> }) =>
  (before.history[1] === 0 || before.history[1] === history[1]) &&
  (before.history[2] === 0 || before.history[2] === history[2]) &&
  (before.history[3] === 0 || before.history[3] === history[3]);

export const retriedForkReplays = () => forkRetry === null || forkRetry === forkedFrom;
