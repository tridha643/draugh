/**
 * Models one human moving and then restacking a card while the network drops (`performRequest`, `replay` and
 * `loadBoard` in `web/src/engine/deskClient.ts`). Both edits PATCH `/v1/cards/:id/frame`, so they share one
 * `METHOD path` key. A PATCH is sent, then lands or fails, and a failed one waits in the outbox only if it is still
 * the newest write for its key. A client that isn't online drops every write. The first good board read puts it online,
 * and a later failed read leaves it there.
 *
 * Left out: refused writes, the outbox limit, page unload, and edits from other people.
 */
type Edit = "move" | "restack";

let network: "up" | "down" = "up";
let loaded = false;
let online = false;
let made: Edit[] = [];
let flying: Edit[] = [];
let outbox: Edit[] = [];
let saved: Edit[] = [];
let newest: Edit | null = null;
let outages: 0 | 1 = 0;

/** There is nothing to edit before the first load. */
export const edit = (kind: Edit) => {
  if (!loaded || made.includes(kind) || (kind === "restack" && !made.includes("move"))) return;
  made = [...made, kind];
  if (!online) return;
  newest = kind;
  if (outbox.length > 0) outbox = [...outbox, kind];
  else flying = [...flying, kind];
};

export const networkDrops = () => {
  if (network === "down" || outages === 1) return;
  outages = 1;
  network = "down";
};

export const streamReopens = () => {
  if (network === "up") return;
  network = "up";
};

export const writeSettles = (kind: Edit) => {
  if (!flying.includes(kind)) return;
  flying = flying.filter((entry) => entry !== kind);
  if (network === "up") saved = [...saved, kind];
  else if (newest === kind) outbox = [...outbox, kind];
};

export const outboxReplays = () => {
  const next = outbox[0];
  if (network === "down" || next === undefined) return;
  outbox = outbox.slice(1);
  saved = [...saved, next];
};

/** A focus or an event reads the board. It can fail while the stream lives on, for example with one 503. */
export const boardIsRead = (succeeds: boolean) => {
  if (!succeeds || network === "down") return;
  loaded = true;
  online = true;
};

const waiting = (kind: Edit) => saved.includes(kind) || flying.includes(kind) || outbox.includes(kind);

export const everyEditIsSavedOrWaiting = () => made.every(waiting);

export const loadedClientAcceptsWrites = () => !loaded || online;
