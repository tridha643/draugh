/**
 * Models one human moving and restacking a card while the network drops (`sendFrame` in
 * `web/src/engine/server-sync/frameWriteQueue.ts`, `sendRaw` and `replay` in `writeOutbox.ts`, and `loadBoard` in
 * `deskClient.ts`, all in that folder). A card's frame PATCHes go out one at a time. A waiting PATCH gives
 * way to a newer one that sets the same fields. One that fails goes to the outbox, which replays in order, and the
 * PATCH waiting behind it goes next. A client that isn't online drops every write. The first good board read puts it
 * online, and a later failed read leaves it there.
 *
 * A closing page sends a copy of each waiting PATCH, and the originals stay in line in case the page survives.
 *
 * Left out: refused writes, the outbox limit, other cards, and edits from other people.
 */
type Write = { field: "x" | "z"; value: number };

let network: "up" | "down" = "up";
let loaded = false;
let online = false;
let local = { x: 0, z: 0 };
let server = { x: 0, z: 0 };
let flying: Write | null = null;
let waiting: Write[] = [];
let outbox: Write[] = [];
let outages: 0 | 1 = 0;

const save = ({ field, value }: Write) => {
  server = field === "x" ? { ...server, x: value } : { ...server, z: value };
};

const startNext = () => {
  flying = waiting[0] ?? null;
  waiting = waiting.slice(1);
};

/** There is nothing to edit before the first load. */
export const edit = (field: "x" | "z") => {
  const value = local[field] + 1;
  if (!loaded || value > 2) return;
  local = field === "x" ? { ...local, x: value } : { ...local, z: value };
  if (!online) return;
  const write: Write = { field, value };
  if (waiting.at(-1)?.field === field) waiting = [...waiting.slice(0, -1), write];
  else if (flying !== null || waiting.length > 0) waiting = [...waiting, write];
  else if (outbox.length > 0) outbox = [...outbox, write];
  else flying = write;
};

export const networkDrops = () => {
  if (network === "down" || outages === 1) return;
  outages = 1;
  network = "down";
};

export const networkReturns = () => {
  network = "up";
};

export const writeSettles = () => {
  if (flying === null) return;
  if (network === "up") {
    save(flying);
    startNext();
  } else {
    outbox = [...outbox, flying];
    flying = null;
  }
};

/** The copies may be lost. */
export const pageCloses = (arrives: boolean) => {
  if (arrives && network === "up") waiting.forEach(save);
};

export const outboxReplays = () => {
  const next = outbox[0];
  if (network === "down" || next === undefined) return;
  save(next);
  outbox = outbox.slice(1);
  if (outbox.length === 0) startNext();
};

/** A focus or an event reads the board. It can fail while the stream lives on, for example with one 503. */
export const boardIsRead = (succeeds: boolean) => {
  if (!succeeds || network === "down") return;
  loaded = true;
  online = true;
};

export const everyEditIsSaved = () =>
  flying !== null || waiting.length > 0 || outbox.length > 0 || (server.x === local.x && server.z === local.z);

export const loadedClientAcceptsWrites = () => !loaded || online;
