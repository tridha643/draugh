// why: `commitBoard` runs in `transactionSync`, so a save is one step, but the client read the Card in an earlier request. Not checked: retrying a fork after its source is deleted, which answers 404, frames, edges, kits, marks and `baseVersion` in the body.
type Client = "browser" | "agent";
type Edit = "body" | "title" | "nothing";
interface Seen {
  version: number;
  content: number;
  title: number;
}
interface Card extends Seen {
  rev: number;
}

let card: Card | null = null;
let saves = 0;
let history: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
let snapshot: Card | null = null;
let seen: Record<Client, Seen | null> = { browser: null, agent: null };
let forkedFrom = 0;
let forkRetry: number | null = null;
let lastSaver: Client = "agent";

const seenOf = (from: Card | null): Seen =>
  from === null
    ? { version: 0, content: 0, title: 0 }
    : { version: from.version, content: from.content, title: from.title };

export const readCard = (client: Client) => {
  seen[client] = seenOf(card);
};

export const saveCard = (client: Client, edit: Edit) => {
  const base = seen[client];
  if (base === null || saves === 3 || (card === null && edit !== "body")) return;
  if (base.version !== seenOf(card).version) return;
  saves += 1;
  lastSaver = client;
  const rev = history[1] === 0 ? 1 : history[2] === 0 ? 2 : 3;
  history[rev] = saves;
  card = {
    rev,
    version: edit === "nothing" ? base.version : saves,
    content: edit === "body" ? saves : base.content,
    title: edit === "title" ? saves : seenOf(card).title,
  };
  if (snapshot === null) snapshot = { ...card };
  seen[client] = seenOf(card);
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
  seen: Record<Client, Seen | null>;
}) => {
  const base = before.seen[lastSaver];
  const current = seenOf(before.card);
  return saves === before.saves || (base !== null && base.content === current.content && base.title === current.title);
};

/** @always */
export const savedRevisionsNeverChange = (before: { history: Record<1 | 2 | 3, number> }) =>
  (before.history[1] === 0 || before.history[1] === history[1]) &&
  (before.history[2] === 0 || before.history[2] === history[2]) &&
  (before.history[3] === 0 || before.history[3] === history[3]);

export const retriedForkReplays = () => forkRetry === null || forkRetry === forkedFrom;
