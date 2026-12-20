/**
 * Models Claude editing a card without sending a title, its client sending that same request twice, and Codex renaming
 * the card (`src/control/cards.ts`). `writeCard` reads the board's seq first. `commitCard`
 * (`src/adapters/kyber/store.ts`) then checks the idempotency key and `baseVersion` under the board's row lock and
 * saves with the title the card has by then, and the event follows when the returned card's seq is past the one read.
 * That makes a write two steps. Codex's rename is one step. Filling in the title in the first step instead undoes the
 * rename and refuses the retry.
 *
 * Left out: edges, kits and forks.
 */
type Attempt = 1 | 2;

let card = { content: 1, title: "Old" as "Old" | "New", seq: 1 };
let receiptSeq = 0;
let reads: { 1: number; 2: number } = { 1: 0, 2: 0 };
let answered = { 1: false, 2: false };
let wasRenamed = false;
let commits = 0;
let events = 0;

export const readCard = (attempt: Attempt) => {
  if (reads[attempt] !== 0 || answered[attempt]) return;
  reads = { ...reads, [attempt]: card.seq };
};

export const commitEdit = (attempt: Attempt) => {
  const seenSeq = reads[attempt];
  if (seenSeq === 0) return;
  reads = { ...reads, [attempt]: 0 };
  answered = { ...answered, [attempt]: true };
  if (receiptSeq !== 0) {
    if (receiptSeq > seenSeq) events += 1;
    return;
  }
  if (card.content !== 1) return;
  card = { ...card, content: 2, seq: card.seq + 1 };
  receiptSeq = card.seq;
  commits += 1;
  events += 1;
};

export const renameCard = () => {
  if (wasRenamed) return;
  card = { ...card, title: "New", seq: card.seq + 1 };
  wasRenamed = true;
};

export const retryCommitsOnce = () => commits <= 1;

export const eachCommitIsAnnouncedOnce = () => events === commits;

export const renameIsKept = () => !wasRenamed || card.title === "New";
