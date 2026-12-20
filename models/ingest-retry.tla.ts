/**
 * Models one X post ingest whose client sends it twice with one idempotency key (`commitPost` in
 * `src/control/ingest.ts`). The server screenshots the post, reads the card, then commits in a later transaction, so a
 * send is two steps. The saved body holds the screenshot only when the capture worked. The stored key remembers the
 * request, not the body, so a second send gets the first card. Only the transaction that saves the card publishes an event.
 *
 * Left out: several posts per call, which commit one at a time under one key each, and edits to the post on X.
 */
type Send = 1 | 2;
type Body = "with shot" | "text only";

let card: Body | null = null;
let isKeyStored = false;
let reads: { 1: Body | null; 2: Body | null } = { 1: null, 2: null };
let sent = { 1: false, 2: false };
let commits = 0;
let events = 0;

export const readPost = (send: Send, body: Body) => {
  if (sent[send]) return;
  sent = { ...sent, [send]: true };
  if (card === body) return;
  reads = { ...reads, [send]: body };
};

export const commitPost = (send: Send) => {
  const body = reads[send];
  if (body === null) return;
  reads = { ...reads, [send]: null };
  if (isKeyStored) return;
  events += 1;
  card = body;
  isKeyStored = true;
  commits += 1;
};

export const bothSendsSaveOneCard = () => commits <= 1;

export const eachCommitIsAnnouncedOnce = () => events === commits;
