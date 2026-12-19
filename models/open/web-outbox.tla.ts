/**
 * Models one human moving and then restacking a card while the network drops (`performRequest`, `replay` and
 * `loadBoard` in `web/src/engine/deskClient.ts`). Both edits PATCH `/v1/cards/:id/frame`, so they share one
 * `METHOD path` key. A PATCH is sent, then lands or fails, and a failed one waits in the outbox only if it is still
 * the newest write for its key. A failed board read turns `online` off, and an offline client drops every write.
 * The stream turns it back on only when it reopens.
 *
 * Left out: refused writes, the outbox limit, page unload, and edits from other people.
 */
type Edit = "move" | "restack";

let network: "up" | "down" = "up";
let online = true;
let made: Edit[] = [];
let flying: Edit[] = [];
let outbox: Edit[] = [];
let saved: Edit[] = [];
let newest: Edit | null = null;
let outages: 0 | 1 = 0;
let failedReads: 0 | 1 = 0;

export const edit = (kind: Edit) => {
  if (made.includes(kind) || (kind === "restack" && !made.includes("move"))) return;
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
  online = true;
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

/** A focus or an event reads the board. It fails in an outage, or from one 502 to 504 reply while the stream lives on. */
export const boardReadFails = () => {
  if (failedReads === 1) return;
  failedReads = 1;
  online = false;
};

const waiting = (kind: Edit) => saved.includes(kind) || flying.includes(kind) || outbox.includes(kind);

export const everyEditIsSavedOrWaiting = () => made.every(waiting);

export const liveClientAcceptsWrites = () => network === "down" || online;
