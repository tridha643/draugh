// why: a card's PATCHes go out one at a time, and one that fails moves to the outbox while the next goes out. Not checked: refused writes, the outbox limit, other cards and other people's edits.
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

// why: the copies a closing page sends may be lost, and the originals stay in line in case it survives.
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

// why: a read can fail while the stream lives on, for example with one 503.
export const boardIsRead = (succeeds: boolean) => {
  if (!succeeds || network === "down") return;
  loaded = true;
  online = true;
};

export const everyEditIsSaved = () =>
  flying !== null || waiting.length > 0 || outbox.length > 0 || (server.x === local.x && server.z === local.z);

export const loadedClientAcceptsWrites = () => !loaded || online;
