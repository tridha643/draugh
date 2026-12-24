// why: every check runs under the Board's row lock, so a write is one step. Version 1 is the one both attempts send. Not checked: edges, kits, forks, moves and reverts.
type Attempt = 1 | 2;

let card = { content: 1, title: "Old" as "Old" | "New", seq: 1, version: 1 };
let receiptSeq = 0;
let answered = { 1: false, 2: false };
let wasRenamed = false;
let revised = false;
let replies = { 1: 0, 2: 0 };
let commits = 0;
let events = 0;

export const commitEdit = (attempt: Attempt) => {
  if (answered[attempt]) return;
  answered = { ...answered, [attempt]: true };
  if (receiptSeq !== 0) {
    replies = { ...replies, [attempt]: receiptSeq };
    return;
  }
  if (card.version !== 1) return;
  card = { content: 2, title: "Old", seq: card.seq + 1, version: card.seq + 1 };
  receiptSeq = card.seq;
  replies = { ...replies, [attempt]: receiptSeq };
  commits += 1;
  events += 1;
};

export const reviseBody = () => {
  if (revised) return;
  card = { ...card, content: 3, seq: card.seq + 1, version: card.seq + 1 };
  revised = true;
};

export const renameCard = () => {
  if (wasRenamed) return;
  card = { ...card, title: "New", seq: card.seq + 1, version: card.seq + 1 };
  wasRenamed = true;
};

export const retryCommitsOnce = () => commits <= 1;

export const eachCommitIsAnnouncedOnce = () => events === commits;

export const renameIsKept = () => !wasRenamed || card.title === "New";

export const revisionIsKept = () => !revised || card.content === 3;

export const retriesReplayOriginalResult = () =>
  !answered[1] || !answered[2] || (replies[1] === receiptSeq && replies[2] === receiptSeq);
