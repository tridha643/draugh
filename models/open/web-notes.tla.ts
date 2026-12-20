/**
 * Models one new sticky note from typing to the server (`persistNote`, `syncNote` and `onReconnect` in
 * `web/src/useBoardState.ts`, `postNote` and `updateNote` in `web/src/engine/deskClient.ts`). Saving waits on the
 * network, so a create is sent, then lands, then is answered or loses its reply. PATCHes queue per note, so one
 * runs at a time. Each retry sends a new `Idempotency-Key`, and `POST /v1/marks` ignores the key, so a retry is a
 * second create. The text is a version number.
 *
 * Left out: notes pinned to unsaved ink, position, tone, Send, undo, and board reads that bring the lost note back.
 */
type Text = 1 | 2;

let text: Text = 1;
let onBoard = true;
let serverId: number | null = null;
let server: { text: Text; resolved: boolean }[] = [];
let create: { text: Text; landed: boolean } | null = null;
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
  owed = false;
  if (serverId !== null) resolving = true;
};

/** The debounce fires. `persistNote` drops it while a create is out, so the create's answer must catch newer text. */
export const saveStarts = () => {
  if (!owed || patch !== null) return;
  owed = false;
  if (create !== null) return;
  if (serverId === null) create = { text, landed: false };
  else patch = text;
};

export const createLands = () => {
  if (create === null || create.landed) return;
  server = [...server, { text: create.text, resolved: false }];
  create = { ...create, landed: true };
};

export const createIsAnswered = () => {
  if (create === null || !create.landed) return;
  serverId = server.length - 1;
  if (!onBoard) resolving = true;
  else if (create.text !== text) owed = true;
  create = null;
};

/** The connection drops after the commit. The note stays local, and reconnecting saves it again. */
export const createReplyIsLost = () => {
  if (create === null || !create.landed || lostReplies === 1) return;
  lostReplies = 1;
  create = null;
  owed = onBoard;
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
