// why: saving waits on the network, so a create is sent, then lands, then is answered or loses its reply. Not checked: notes pinned to unsaved ink, position, tone, Send, undo and Board reads.
type Text = 1 | 2;

let text: Text = 1;
let onBoard = true;
let serverId: number | null = null;
let server: { text: Text; resolved: boolean }[] = [];
let create: { text: Text; landed: boolean } | null = null;
let failed = false;
let patch: Text | null = null;
let resolving = false;
let owed = true;
let lostReplies: 0 | 1 = 0;

const settled = () => create === null && patch === null && !resolving && !owed;

export const humanTypes = () => {
  if (text === 2 || !onBoard) return;
  text = 2;
  owed = true;
};

export const humanDiscards = () => {
  if (!onBoard) return;
  onBoard = false;
  owed = failed;
  if (serverId !== null) resolving = true;
};

// why: `persistNote` drops a save while a create is out, so the create's answer must catch newer text.
export const saveStarts = () => {
  if (!owed || patch !== null) return;
  owed = false;
  if (create !== null) return;
  if (serverId === null) create = { text, landed: false };
  else patch = text;
};

export const createLands = () => {
  if (create === null || create.landed) return;
  if (server.length === 0) server = [{ text: create.text, resolved: false }];
  create = { ...create, landed: true };
};

export const createIsAnswered = () => {
  if (create === null || !create.landed) return;
  serverId = 0;
  if (!onBoard) resolving = true;
  else if (create.text !== text || failed) owed = true;
  create = null;
  failed = false;
};

export const createReplyIsLost = () => {
  if (create === null || !create.landed || lostReplies === 1) return;
  lostReplies = 1;
  create = null;
  failed = true;
  owed = true;
};

export const patchLands = () => {
  if (patch === null || serverId === null) return;
  const next = patch;
  server = server.map((mark, index) => (index === serverId ? { ...mark, text: next } : mark));
  patch = null;
};

export const resolveLands = () => {
  if (!resolving || serverId === null) return;
  server = server.map((mark, index) => (index === serverId ? { ...mark, resolved: true } : mark));
  resolving = false;
};

export const oneNoteMakesOneMark = () => server.length <= 1;

export const lastTextIsSaved = () => !settled() || !onBoard || server.some((mark) => mark.text === text);

export const discardedNoteIsResolved = () => !settled() || onBoard || server.every((mark) => mark.resolved);
