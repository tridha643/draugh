/**
 * Models one X post ingest whose client sends it twice with one idempotency key (`commitPost` in
 * `src/control/ingest.ts`). The server screenshots the post, reads the card, then commits in a later transaction, so a
 * send is two steps. The saved body holds the screenshot only when the capture worked, and the stored key remembers
 * the body and the version it was based on. The event goes out after every commit call that succeeds.
 *
 * Left out: several posts per call, which commit one at a time under one key each, and edits to the post on X.
 */
type Send = 1 | 2;
type Body = "with shot" | "text only";
interface Request {
  body: Body;
  base: Body | null;
}

let card: Body | null = null;
let receipt: Request | null = null;
let requests: { 1: Request | null; 2: Request | null } = { 1: null, 2: null };
let sent = { 1: false, 2: false };
let commits = 0;
let events = 0;
let isRetryRefused = false;

export const readPost = (send: Send, body: Body) => {
  if (sent[send]) return;
  sent = { ...sent, [send]: true };
  if (card === body) return;
  requests = { ...requests, [send]: { body, base: card } };
};

export const commitPost = (send: Send) => {
  const request = requests[send];
  if (request === null) return;
  requests = { ...requests, [send]: null };
  if (receipt === null) {
    card = request.body;
    receipt = request;
    commits += 1;
    events += 1;
  } else if (receipt.body === request.body && receipt.base === request.base) events += 1;
  else isRetryRefused = true;
};

export const retryIsNeverRefused = () => !isRetryRefused;

export const eachCommitIsAnnouncedOnce = () => events === commits;
