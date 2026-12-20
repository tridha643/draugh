/**
 * Models an agent following a card with `board_snapshot`'s `since` while others revise it and a human restores an
 * older snapshot (`sinceFilter` in `src/control/cards.ts`, `restoreBoard` in `src/adapters/kyber/store.ts`). Each
 * write is one transaction, and a snapshot is one query. A restore puts back the old card under the board's new
 * seq and the card's next revision number, unless the card hasn't changed since.
 *
 * Left out: deletes, which `since` never reports, and marks, which a restore puts back the same way.
 */
interface Card {
  content: number;
  seq: number;
  rev: number;
}

const FIRST: Card = { content: 1, seq: 1, rev: 1 };

let card: Card = FIRST;
let seq = 1;
/** Every snapshot in Activity, oldest first. */
let history: Card[] = [FIRST];
let labels: number[] = [1];
let reader = { seq: 1, content: 1 };

export const reviseCard = () => {
  if (seq === 5) return;
  seq += 1;
  card = { content: seq, seq, rev: card.rev + 1 };
  history = [...history, card];
  labels = [...labels, card.rev];
};

export const restoreBoard = (index: 0 | 1) => {
  const target = history[index];
  if (target === undefined || seq === 5) return;
  seq += 1;
  if (card.seq !== target.seq) {
    card = { content: target.content, seq, rev: Math.max(...labels) + 1 };
    labels = [...labels, card.rev];
  }
  history = [...history, card];
};

export const readSince = () => {
  reader = { seq, content: card.seq > reader.seq ? card.content : reader.content };
};

export const caughtUpReadersSeeTheCurrentCard = () => reader.seq !== seq || reader.content === card.content;

export const revisionLabelsAreUnique = () => new Set(labels).size === labels.length;
