/**
 * Models two clients saving one Card on the Cloudflare host, plus a Board restore, a delete and a retried fork:
 * `putCard`, `restoreBoard`, `deleteCard` and `forkCard` in `scripts/cloudflare/board-storage.mjs`, and
 * `handleCardWrite` in `scripts/cloudflare/router.mjs`. `commitBoard` runs in `transactionSync`, so each save is one
 * step. A client reads the Card in an earlier request, so another save can land in between.
 *
 * The rules come from `docs/api-contract.md` (Preconditions) and `CONTEXT.md` (Card, Variant). Each save has its own
 * content number. Left out: frames, edges, kits, marks, and clients that send `baseVersion` in the body, which works.
 */
type Client = "browser" | "agent";
interface Card {
  rev: number;
  content: number;
}

let card: Card | null = null;
let saves = 0;
/** `card_revisions`, keyed by `rev`: the content saved under each revision number. */
let history: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
/** The Board snapshot taken by the first save. */
let snapshot: Card | null = null;
/** What each client last read, sent as `If-Match`, or `If-None-Match: *` when there was no Card. */
let seen: Record<Client, number | null> = { browser: null, agent: null };
let forkedFrom = 0;
let forkRetry: "none" | "replayed" | "rejected" = "none";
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
  const rev = card === null ? 1 : card.rev + 1;
  if (rev === 1 || rev === 2 || rev === 3) history[rev] = saves;
  card = { rev, content: saves };
  if (snapshot === null) snapshot = card;
  seen[client] = saves;
};

export const restoreFirstSnapshot = () => {
  if (snapshot === null) return;
  card = snapshot;
};

export const deleteCard = () => {
  card = null;
};

/** The first fork succeeds, but its response is lost. */
export const forkCard = () => {
  if (card === null || forkedFrom !== 0) return;
  forkedFrom = card.content;
};

/** The retry sends the same key. Its fingerprint covers the source content at the time of the retry. */
export const retryFork = () => {
  if (card === null || forkedFrom === 0 || forkRetry !== "none") return;
  forkRetry = card.content === forkedFrom ? "replayed" : "rejected";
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

export const retriedForkReplays = () => forkRetry !== "rejected";
