/**
 * Models Claude editing a card without sending a title, its client sending that same request twice, and Codex renaming
 * the card (`src/control/cards.ts`). `writeCard` reads the current title and the board's seq first. `commitCard`
 * (`src/adapters/kyber/store.ts`) then checks the idempotency key and `baseVersion` under the board's row lock and
 * saves, and the event follows when the returned card's seq is past the one read. That makes a write two steps.
 * Codex sends its title and the current `baseVersion`, so its write depends on no earlier read and is one step.
 *
 * Left out: edges, kits, and forks, which build their payload from the source card the same way.
 */
type Attempt = 1 | 2;
interface Read {
  title: "Old" | "New";
  seq: number;
}

let card = { content: 1, title: "Old" as "Old" | "New", seq: 1 };
let receipt: Read | null = null;
let reads: { 1: Read | null; 2: Read | null } = { 1: null, 2: null };
let answered = { 1: false, 2: false };
let wasRenamed = false;
let isRetryRefused = false;
let commits = 0;
let events = 0;

export const readCard = (attempt: Attempt) => {
  if (reads[attempt] !== null || answered[attempt]) return;
  reads = { ...reads, [attempt]: { title: card.title, seq: card.seq } };
};

export const commitEdit = (attempt: Attempt) => {
  const read = reads[attempt];
  if (read === null) return;
  reads = { ...reads, [attempt]: null };
  answered = { ...answered, [attempt]: true };
  if (receipt !== null) {
    if (receipt.title !== read.title) isRetryRefused = true;
    else if (receipt.seq > read.seq) events += 1;
    return;
  }
  if (card.content !== 1) return;
  card = { content: 2, title: read.title, seq: card.seq + 1 };
  receipt = { title: card.title, seq: card.seq };
  commits += 1;
  events += 1;
};

export const renameCard = () => {
  if (wasRenamed) return;
  card = { ...card, title: "New", seq: card.seq + 1 };
  wasRenamed = true;
};

export const retryCommitsOnce = () => commits <= 1;

export const retryReplaysTheFirstResult = () => !isRetryRefused;

export const eachCommitIsAnnouncedOnce = () => events === commits;

export const renameIsKept = () => !wasRenamed || card.title === "New";
