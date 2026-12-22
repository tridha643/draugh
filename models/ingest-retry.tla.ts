// why: the server takes the screenshot and reads the card before a later commit, so a send is two steps. Not checked: several posts per call and edits to the post on X.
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
